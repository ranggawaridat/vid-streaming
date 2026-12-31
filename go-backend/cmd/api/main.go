package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/cors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/joho/godotenv"
	amqp "github.com/rabbitmq/amqp091-go"
	"github.com/redis/go-redis/v9"

	"vod-app/internal/storage"
)

type App struct {
	DB       *pgxpool.Pool
	Redis    *redis.Client
	S3       *s3.Client
	Presign  *s3.PresignClient
	Bucket   string
	RabbitCh *amqp.Channel
}

type Video struct {
	ID        string  `json:"id"`
	Title     string  `json:"title"`
	RawKey    string  `json:"raw_key"`
	HLSURL    *string `json:"hls_url"`
	Status    string  `json:"status"`
	CreatedAt string  `json:"created_at"`
}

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
	dbURL := envOr("DATABASE_URL", "postgres://voduser:vodpassword@localhost:5432/vod_db")
	redisAddr := envOr("REDIS_ADDR", "localhost:6379")
	rmqURL := envOr("RABBITMQ_URL", "amqp://guest:guest@localhost:5672/")
	s3Endpoint := envOr("S3_ENDPOINT", "http://localhost:9000")
	s3PublicEndpoint := envOr("PUBLIC_S3_URL", s3Endpoint)
	s3Key := envOr("S3_ACCESS_KEY", "minioadmin")
	s3Secret := envOr("S3_SECRET_KEY", "minioadmin")
	s3Bucket := envOr("S3_BUCKET", "videos")
	dbPool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		log.Fatalf("postgres error: %v", err)
	}

	if _, err := dbPool.Exec(ctx, "ALTER TABLE videos ADD COLUMN IF NOT EXISTS progress INTEGER NOT NULL DEFAULT 0"); err != nil {
		log.Fatalf("postgres migration error: %v", err)
	}
	rdb := redis.NewClient(&redis.Options{Addr: redisAddr})
	s3Client, err := storage.NewS3Client(ctx, s3Endpoint, s3Key, s3Secret)
	if err != nil {
		log.Fatalf("s3 error: %v", err)
	}
	publicS3Client, err := storage.NewS3Client(ctx, s3PublicEndpoint, s3Key, s3Secret)
	if err != nil {
		log.Fatalf("public s3 error: %v", err)
	}

	rmqConn, err := amqp.Dial(rmqURL)
	if err != nil {
		log.Fatalf("rabbitmq error: %v", err)
	}
	rmqCh, _ := rmqConn.Channel()
	rmqCh.QueueDeclare("video_transcode", true, false, false, false, nil)

	app := &App{
		DB:       dbPool,
		Redis:    rdb,
		S3:       s3Client,
		Presign:  s3.NewPresignClient(publicS3Client),
		Bucket:   s3Bucket,
		RabbitCh: rmqCh,
	}

	r := chi.NewRouter()
	r.Use(middleware.Logger, middleware.Recoverer)
	r.Use(cors.Handler(cors.Options{
		AllowedOrigins: []string{"http://localhost:5173", "http://localhost:3000"},
		AllowedMethods: []string{"GET", "POST", "PUT", "DELETE", "OPTIONS"},
		AllowedHeaders: []string{"Accept", "Authorization", "Content-Type"},
	}))

	// Public routes
	r.Get("/videos", app.ListVideos)
	r.Get("/videos/{id}", app.GetVideo)
	r.Get("/videos/{id}/progress", app.GetProgress)
	r.Get("/videos/{id}/hls", app.GetHLSPlaylist)

	// Admin routes
	r.Post("/videos/upload-url", app.CreateUploadURL)
	r.Post("/videos/{id}/process", app.TriggerTranscode)
	r.Post("/videos/{id}/cancel", app.CancelVideo)
	r.Delete("/videos/{id}", app.DeleteVideo)

	log.Println("API berjalan di :8080")
	log.Fatal(http.ListenAndServe(":8080", r))
}

func (a *App) ListVideos(w http.ResponseWriter, r *http.Request) {
	query := "SELECT id, title, raw_key, hls_url, status, created_at::text FROM videos WHERE status='ready' ORDER BY created_at DESC LIMIT 100"
	if r.URL.Query().Get("status") == "all" {
		query = "SELECT id, title, raw_key, hls_url, status, created_at::text FROM videos ORDER BY created_at DESC LIMIT 100"
	}
	rows, err := a.DB.Query(r.Context(), query)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	defer rows.Close()

	items := make([]Video, 0)
	for rows.Next() {
		var v Video
		rows.Scan(&v.ID, &v.Title, &v.RawKey, &v.HLSURL, &v.Status, &v.CreatedAt)
		items = append(items, v)
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(items)
}

func (a *App) CreateUploadURL(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Title string `json:"title"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Title == "" {
		http.Error(w, `{"error":"title is required"}`, http.StatusBadRequest)
		return
	}

	id := uuid.New().String()
	rawKey := fmt.Sprintf("raw/%s.mp4", id)

	_, err := a.DB.Exec(r.Context(),
		"INSERT INTO videos (id, title, raw_key, status) VALUES ($1, $2, $3, 'pending')",
		id, req.Title, rawKey,
	)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}

	presigned, err := a.Presign.PresignPutObject(r.Context(), &s3.PutObjectInput{
		Bucket: aws.String(a.Bucket),
		Key:    aws.String(rawKey),
	}, s3.WithPresignExpires(15*time.Minute))
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"video_id":   id,
		"raw_key":    rawKey,
		"upload_url": presigned.URL,
	})
}

func (a *App) GetHLSPlaylist(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var status string
	err := a.DB.QueryRow(r.Context(), "SELECT status FROM videos WHERE id=$1", id).Scan(&status)
	if err != nil || status != "ready" {
		http.Error(w, "Video tidak ditemukan", http.StatusNotFound)
		return
	}

	key := "hls/" + id + "/index.m3u8"
	obj, err := a.S3.GetObject(r.Context(), &s3.GetObjectInput{
		Bucket: aws.String(a.Bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		http.Error(w, "Playlist tidak tersedia", http.StatusNotFound)
		return
	}
	defer obj.Body.Close()
	raw, err := io.ReadAll(obj.Body)
	if err != nil {
		http.Error(w, "Gagal membaca playlist", http.StatusInternalServerError)
		return
	}

	lines := strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n")
	for i, line := range lines {
		if line == "" || strings.HasPrefix(line, "#") {
			if strings.HasPrefix(line, "#EXT-X-MAP:URI=") {
				lines[i] = rewriteURIAttribute(line, func(uri string) string {
					return a.presignHLSURI(r.Context(), id, uri)
				})
			}
			continue
		}
		lines[i] = a.presignHLSURI(r.Context(), id, line)
	}

	w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
	w.Header().Set("Cache-Control", "no-store")
	w.Write([]byte(strings.Join(lines, "\n")))
}

func rewriteURIAttribute(line string, rewrite func(string) string) string {
	const marker = `URI="`
	start := strings.Index(line, marker)
	if start < 0 {
		return line
	}
	start += len(marker)
	end := strings.Index(line[start:], `"`)
	if end < 0 {
		return line
	}
	end += start
	return line[:start] + rewrite(line[start:end]) + line[end:]
}

func (a *App) presignHLSURI(ctx context.Context, id, uri string) string {
	uri = strings.TrimSpace(uri)
	if uri == "" {
		return uri
	}
	if strings.HasPrefix(uri, "http://") || strings.HasPrefix(uri, "https://") {
		parsed, err := url.Parse(uri)
		if err == nil {
			uri = strings.TrimPrefix(parsed.Path, "/")
		}
	}
	uri = strings.TrimPrefix(path.Clean(uri), "/")
	if uri == "." || uri == ".." || strings.HasPrefix(uri, "../") {
		return uri
	}
	key := "hls/" + id + "/" + uri
	presigned, err := a.Presign.PresignGetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(a.Bucket),
		Key:    aws.String(key),
	}, s3.WithPresignExpires(15*time.Minute))
	if err != nil {
		return uri
	}
	return presigned.URL
}

func (a *App) TriggerTranscode(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var rawKey string
	err := a.DB.QueryRow(r.Context(), "SELECT raw_key FROM videos WHERE id=$1", id).Scan(&rawKey)
	if err != nil {
		http.Error(w, "Video tidak ditemukan", 404)
		return
	}

	payload, _ := json.Marshal(map[string]string{"video_id": id, "raw_key": rawKey})
	if err := a.RabbitCh.PublishWithContext(r.Context(), "", "video_transcode", false, false, amqp.Publishing{
		ContentType:  "application/json",
		DeliveryMode: amqp.Persistent,
		Body:         payload,
	}); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	a.Redis.Del(r.Context(), "video:"+id+":cancel")
	a.DB.Exec(r.Context(), "UPDATE videos SET status='processing' WHERE id=$1", id)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusAccepted)
	w.Write([]byte(`{"message":"Video masuk antrean transcoding"}`))
}

func (a *App) GetProgress(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	cached, err := a.Redis.Get(r.Context(), "video:"+id+":progress").Result()
	if err == nil && cached != "" {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(cached))
		return
	}

	var status string
	var progress int
	err = a.DB.QueryRow(r.Context(), "SELECT status, progress FROM videos WHERE id=$1", id).Scan(&status, &progress)
	if err != nil {
		http.Error(w, "Video tidak ditemukan", 404)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"progress": progress,
		"message":  "Status video: " + status,
		"stage":    status,
	})
}

func (a *App) CancelVideo(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var status string
	err := a.DB.QueryRow(r.Context(), "SELECT status FROM videos WHERE id=$1", id).Scan(&status)
	if err != nil {
		http.Error(w, "Video tidak ditemukan", 404)
		return
	}
	if status != "pending" && status != "processing" {
		http.Error(w, "Video tidak sedang diproses.", 409)
		return
	}
	tag, err := a.DB.Exec(r.Context(),
		"UPDATE videos SET status='canceled', progress=0 WHERE id=$1 AND status IN ('pending','processing')", id)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if tag.RowsAffected() == 0 {
		http.Error(w, "Video tidak sedang diproses.", 409)
		return
	}
	a.Redis.Set(r.Context(), "video:"+id+":cancel", "1", 24*time.Hour)
	a.Redis.Del(r.Context(), "video:"+id+":progress")
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"ok": true, "id": id})
}

func (a *App) GetVideo(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	cacheKey := "video:" + id

	if cached, err := a.Redis.Get(r.Context(), cacheKey).Result(); err == nil {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(cached))
		return
	}

	var v Video
	err := a.DB.QueryRow(r.Context(),
		"SELECT id, title, raw_key, hls_url, status, created_at::text FROM videos WHERE id=$1", id,
	).Scan(&v.ID, &v.Title, &v.RawKey, &v.HLSURL, &v.Status, &v.CreatedAt)
	if err != nil {
		http.Error(w, "Not found", 404)
		return
	}

	data, _ := json.Marshal(v)
	a.Redis.Set(r.Context(), cacheKey, data, 10*time.Minute)
	w.Header().Set("Content-Type", "application/json")
	w.Write(data)
}

func (a *App) DeleteVideo(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var rawKey string
	err := a.DB.QueryRow(r.Context(), "SELECT raw_key FROM videos WHERE id=$1", id).Scan(&rawKey)
	if err != nil {
		http.Error(w, "Video tidak ditemukan", http.StatusNotFound)
		return
	}

	if rawKey != "" {
		if err = deleteObjectIfExists(r.Context(), a.S3, a.Bucket, rawKey); err != nil {
			http.Error(w, "Gagal menghapus berkas raw: "+err.Error(), http.StatusInternalServerError)
			return
		}
	}

	hlsPrefix := "hls/" + id + "/"
	paginator := s3.NewListObjectsV2Paginator(a.S3, &s3.ListObjectsV2Input{
		Bucket: aws.String(a.Bucket),
		Prefix: aws.String(hlsPrefix),
	})
	for paginator.HasMorePages() {
		page, pageErr := paginator.NextPage(r.Context())
		if pageErr != nil {
			http.Error(w, "Gagal membaca berkas HLS: "+pageErr.Error(), http.StatusInternalServerError)
			return
		}
		for _, object := range page.Contents {
			if object.Key == nil {
				continue
			}
			if deleteErr := deleteObjectIfExists(r.Context(), a.S3, a.Bucket, *object.Key); deleteErr != nil {
				http.Error(w, "Gagal menghapus berkas HLS: "+deleteErr.Error(), http.StatusInternalServerError)
				return
			}
		}
	}

	if _, err = a.DB.Exec(r.Context(), "DELETE FROM videos WHERE id=$1", id); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	a.Redis.Del(r.Context(), "video:"+id)
	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(`{"ok":true}`))
}

func deleteObjectIfExists(ctx context.Context, client *s3.Client, bucket, key string) error {
	_, err := client.DeleteObject(ctx, &s3.DeleteObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(key),
	})
	if err == nil {
		return nil
	}
	var apiErr smithy.APIError
	if errors.As(err, &apiErr) {
		switch apiErr.ErrorCode() {
		case "NoSuchKey", "NoSuchObject", "NotFound", "404":
			return nil
		}
	}
	return err
}
