package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/joho/godotenv"
	amqp "github.com/rabbitmq/amqp091-go"
	"github.com/redis/go-redis/v9"

	"vod-app/internal/storage"
)

type Job struct {
	VideoID string `json:"video_id"`
	RawKey  string `json:"raw_key"`
}

var ErrCanceled = errors.New("video processing canceled")

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func loadEnv() {
	for _, file := range []string{".env", "../.env"} {
		if err := godotenv.Load(file); err == nil {
			return
		} else if !os.IsNotExist(err) {
			log.Printf("Gagal membaca %s: %v", file, err)
		}
	}
}

func main() {
	loadEnv()
	ctx := context.Background()
	dbPool, err := pgxpool.New(ctx, envOr("DATABASE_URL", "postgres://voduser:vodpassword@localhost:5432/vod_db"))
	if err != nil {
		log.Fatalf("postgres error: %v", err)
	}

	if _, err := dbPool.Exec(ctx, "ALTER TABLE videos ADD COLUMN IF NOT EXISTS progress INTEGER NOT NULL DEFAULT 0"); err != nil {
		log.Fatalf("postgres migration error: %v", err)
	}
	rdb := redis.NewClient(&redis.Options{Addr: envOr("REDIS_ADDR", "localhost:6379")})
	s3Client, err := storage.NewS3Client(
		ctx,
		envOr("S3_ENDPOINT", "http://localhost:9000"),
		envOr("S3_ACCESS_KEY", "minioadmin"),
		envOr("S3_SECRET_KEY", "minioadmin"),
	)
	if err != nil {
		log.Fatalf("s3 error: %v", err)
	}

	rabbitURL := envOr("RABBITMQ_URL", "amqp://guest:guest@localhost:5672/")
	var rmqConn *amqp.Connection
	var rmqCh *amqp.Channel
	for {
		rmqConn, err = amqp.Dial(rabbitURL)
		if err == nil {
			rmqCh, err = rmqConn.Channel()
		}
		if err == nil {
			_, err = rmqCh.QueueDeclare("video_transcode", true, false, false, false, nil)
		}
		if err == nil {
			err = rmqCh.Qos(1, 0, false)
		}
		if err == nil {
			break
		}
		log.Printf("RabbitMQ belum siap: %v; retry 5 detik...", err)
		if rmqCh != nil {
			rmqCh.Close()
		}
		if rmqConn != nil {
			rmqConn.Close()
		}
		time.Sleep(5 * time.Second)
	}

	for {
		msgs, consumeErr := rmqCh.Consume("video_transcode", "", false, false, false, false, nil)
		if consumeErr != nil {
			log.Printf("Gagal consume RabbitMQ: %v; reconnect 5 detik...", consumeErr)
			rmqCh.Close()
			rmqConn.Close()
			time.Sleep(5 * time.Second)
			rmqConn, err = amqp.Dial(rabbitURL)
			if err != nil {
				continue
			}
			rmqCh, err = rmqConn.Channel()
			if err != nil {
				continue
			}
			_, err = rmqCh.QueueDeclare("video_transcode", true, false, false, false, nil)
			if err == nil {
				err = rmqCh.Qos(1, 0, false)
			}
			continue
		}
		log.Println("Worker siap memproses video...")
		for d := range msgs {
			var job Job
			if err := json.Unmarshal(d.Body, &job); err != nil {
				log.Printf("Payload RabbitMQ tidak valid: %v", err)
				d.Nack(false, false)
				continue
			}
			log.Printf("Mulai memproses %s", job.VideoID)
			if err := processVideo(ctx, s3Client, dbPool, rdb, job); err != nil {
				if errors.Is(err, ErrCanceled) {
					log.Printf("Dibatalkan %s", job.VideoID)
					dbPool.Exec(ctx, "UPDATE videos SET status='canceled', progress=0 WHERE id=$1", job.VideoID)
					d.Ack(false)
					continue
				}
				log.Printf("Gagal memproses %s: %v", job.VideoID, err)
				dbPool.Exec(ctx, "UPDATE videos SET status='failed', progress=0 WHERE id=$1", job.VideoID)
				rdb.Set(ctx, "video:"+job.VideoID+":progress", `{"progress":0,"message":"Pemrosesan gagal.","stage":"failed"}`, 24*time.Hour)
				d.Nack(false, false)
				continue
			}
			log.Printf("Selesai memproses %s", job.VideoID)
			d.Ack(false)
		}
		log.Println("Consumer RabbitMQ berhenti; reconnect...")
	}
}

func setProgress(ctx context.Context, rdb *redis.Client, videoID string, progress int, message, stage string) {
	payload, _ := json.Marshal(map[string]any{
		"progress": progress,
		"message":  message,
		"stage":    stage,
	})
	rdb.Set(ctx, "video:"+videoID+":progress", payload, 24*time.Hour)
}

func isCanceled(ctx context.Context, rdb *redis.Client, videoID string) bool {
	value, err := rdb.Get(ctx, "video:"+videoID+":cancel").Result()
	return err == nil && value == "1"
}

func watchCancellation(ctx context.Context, rdb *redis.Client, videoID string, cancel context.CancelFunc) func() {
	stop := make(chan struct{})
	go func() {
		ticker := time.NewTicker(300 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				if isCanceled(ctx, rdb, videoID) {
					cancel()
					return
				}
			case <-stop:
				return
			case <-ctx.Done():
				return
			}
		}
	}()
	return func() { close(stop) }
}

func processVideo(ctx context.Context, s3c *s3.Client, db *pgxpool.Pool, rdb *redis.Client, job Job) error {
	if isCanceled(ctx, rdb, job.VideoID) {
		return ErrCanceled
	}
	processCtx, cancel := context.WithCancel(ctx)
	stopCancellationWatcher := watchCancellation(ctx, rdb, job.VideoID, cancel)
	defer stopCancellationWatcher()
	defer cancel()
	setProgress(ctx, rdb, job.VideoID, 5, "Mengambil berkas raw...", "processing")
	workDir := filepath.Join(os.TempDir(), job.VideoID)
	os.MkdirAll(workDir, 0755)
	defer os.RemoveAll(workDir)

	inputPath := filepath.Join(workDir, "input.mp4")
	hlsDir := filepath.Join(workDir, "hls")
	os.MkdirAll(hlsDir, 0755)

	resp, err := s3c.GetObject(processCtx, &s3.GetObjectInput{
		Bucket: aws.String(envOr("S3_BUCKET", "videos")),
		Key:    aws.String(job.RawKey),
	})
	if err != nil {
		if processCtx.Err() != nil || isCanceled(ctx, rdb, job.VideoID) {
			return ErrCanceled
		}
		return err
	}
	defer resp.Body.Close()

	outFile, _ := os.Create(inputPath)
	io.Copy(outFile, resp.Body)
	outFile.Close()
	setProgress(ctx, rdb, job.VideoID, 20, "Menyiapkan transcoding...", "processing")

	playlistPath := filepath.Join(hlsDir, "index.m3u8")
	cmd := exec.CommandContext(processCtx, "ffmpeg", "-i", inputPath,
		"-vf", "scale='if(gt(ih,720),-2,iw)':'if(gt(ih,720),720,ih)'",
		"-c:v", "libx264",
		"-preset", "veryfast",
		"-crf", "23",
		"-c:a", "aac",
		"-b:a", "128k",
		"-hls_time", "6",
		"-hls_list_size", "0",
		"-f", "hls",
		playlistPath,
	)
	setProgress(ctx, rdb, job.VideoID, 35, "Transcoding video...", "processing")
	if output, err := cmd.CombinedOutput(); err != nil {
		if processCtx.Err() != nil || isCanceled(ctx, rdb, job.VideoID) {
			return ErrCanceled
		}
		return fmt.Errorf("ffmpeg error: %v - %s", err, string(output))
	}
	setProgress(ctx, rdb, job.VideoID, 80, "Mengunggah hasil HLS...", "processing")

	files, _ := os.ReadDir(hlsDir)
	for _, f := range files {
		file, _ := os.Open(filepath.Join(hlsDir, f.Name()))
		s3Key := fmt.Sprintf("hls/%s/%s", job.VideoID, f.Name())
		_, err := s3c.PutObject(processCtx, &s3.PutObjectInput{
			Bucket: aws.String(envOr("S3_BUCKET", "videos")),
			Key:    aws.String(s3Key),
			Body:   file,
		})
		file.Close()
		if err != nil {
			if processCtx.Err() != nil || isCanceled(ctx, rdb, job.VideoID) {
				return ErrCanceled
			}
			return err
		}
	}

	hlsURL := fmt.Sprintf("hls/%s/index.m3u8", job.VideoID)
	setProgress(ctx, rdb, job.VideoID, 95, "Memperbarui status video...", "processing")
	tag, err := db.Exec(ctx,
		"UPDATE videos SET status='ready', hls_url=$1, progress=100 WHERE id=$2 AND status!='canceled'",
		hlsURL, job.VideoID)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrCanceled
	}
	rdb.Del(ctx, "video:"+job.VideoID)
	setProgress(ctx, rdb, job.VideoID, 100, "Selesai diproses.", "ready")
	return err
}
