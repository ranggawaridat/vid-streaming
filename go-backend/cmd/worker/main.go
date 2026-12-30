package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/jackc/pgx/v5/pgxpool"
	amqp "github.com/rabbitmq/amqp091-go"
	"github.com/redis/go-redis/v9"

	"vod-app/internal/storage"
)

type Job struct {
	VideoID string `json:"video_id"`
	RawKey  string `json:"raw_key"`
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	ctx := context.Background()
	dbPool, _ := pgxpool.New(ctx, envOr("DATABASE_URL", "postgres://voduser:vodpassword@localhost:5432/vod_db"))
	rdb := redis.NewClient(&redis.Options{Addr: envOr("REDIS_ADDR", "localhost:6379")})
	s3Client, _ := storage.NewS3Client(
		ctx,
		envOr("S3_ENDPOINT", "http://localhost:9000"),
		envOr("S3_ACCESS_KEY", "minioadmin"),
		envOr("S3_SECRET_KEY", "minioadmin"),
	)

	rmqConn, _ := amqp.Dial(envOr("RABBITMQ_URL", "amqp://guest:guest@localhost:5672/"))
	rmqCh, _ := rmqConn.Channel()
	rmqCh.Qos(1, 0, false)

	msgs, _ := rmqCh.Consume("video_transcode", "", false, false, false, false, nil)
	log.Println("Worker siap memproses video...")

	for d := range msgs {
		var job Job
		json.Unmarshal(d.Body, &job)
		if err := processVideo(ctx, s3Client, dbPool, rdb, job); err != nil {
			log.Printf("Gagal memproses %s: %v", job.VideoID, err)
			dbPool.Exec(ctx, "UPDATE videos SET status='failed' WHERE id=$1", job.VideoID)
			d.Nack(false, false)
			continue
		}
		d.Ack(false)
	}
}

func processVideo(ctx context.Context, s3c *s3.Client, db *pgxpool.Pool, rdb *redis.Client, job Job) error {
	workDir := filepath.Join(os.TempDir(), job.VideoID)
	os.MkdirAll(workDir, 0755)
	defer os.RemoveAll(workDir)

	inputPath := filepath.Join(workDir, "input.mp4")
	hlsDir := filepath.Join(workDir, "hls")
	os.MkdirAll(hlsDir, 0755)

	resp, err := s3c.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String("videos"),
		Key:    aws.String(job.RawKey),
	})
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	outFile, _ := os.Create(inputPath)
	io.Copy(outFile, resp.Body)
	outFile.Close()

	playlistPath := filepath.Join(hlsDir, "index.m3u8")
	cmd := exec.Command("ffmpeg", "-i", inputPath,
		"-c:v", "libx264", "-c:a", "aac",
		"-hls_time", "6",
		"-hls_list_size", "0",
		"-f", "hls", playlistPath,
	)
	if output, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("ffmpeg error: %v - %s", err, string(output))
	}

	files, _ := os.ReadDir(hlsDir)
	for _, f := range files {
		file, _ := os.Open(filepath.Join(hlsDir, f.Name()))
		s3Key := fmt.Sprintf("hls/%s/%s", job.VideoID, f.Name())
		_, err := s3c.PutObject(ctx, &s3.PutObjectInput{
			Bucket: aws.String("videos"),
			Key:    aws.String(s3Key),
			Body:   file,
		})
		file.Close()
		if err != nil {
			return err
		}
	}

	hlsURL := fmt.Sprintf("%s/videos/hls/%s/index.m3u8", envOr("PUBLIC_S3_URL", "http://localhost:9000"), job.VideoID)
	_, err = db.Exec(ctx, "UPDATE videos SET status='ready', hls_url=$1 WHERE id=$2", hlsURL, job.VideoID)
	rdb.Del(ctx, "video:"+job.VideoID)
	return err
}
