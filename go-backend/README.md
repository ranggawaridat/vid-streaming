# KinoVOD Go Backend

Arsitektur backend Video on Demand menggunakan **Go + Chi**, **PostgreSQL**, **S3-compatible (MinIO)**, **Redis**, **RabbitMQ**, **FFmpeg**, dan **Docker Compose**.

## Menjalankan Lokal

1. Jalankan infrastruktur:
   ```bash
   docker compose up -d
   ```

2. Inisialisasi modul Go (pertama kali):
   ```bash
   go mod init vod-app
   go get github.com/go-chi/chi/v5 github.com/go-chi/cors github.com/jackc/pgx/v5/pgxpool \
     github.com/redis/go-redis/v9 github.com/rabbitmq/amqp091-go \
     github.com/aws/aws-sdk-go-v2/config github.com/aws/aws-sdk-go-v2/credentials \
     github.com/aws/aws-sdk-go-v2/service/s3 github.com/google/uuid
   ```

3. Jalankan API dan Worker:
   ```bash
   go run cmd/api/main.go
   go run cmd/worker/main.go
   ```

## Endpoint

- `GET /videos` — Daftar video siap tayang (publik)
- `GET /videos/{id}` — Detail video dengan cache Redis (publik)
- `POST /videos/upload-url` — Buat Presigned PUT URL S3 (khusus admin)
- `POST /videos/{id}/process` — Kirim job transcoding ke RabbitMQ (khusus admin)
- `DELETE /videos/{id}` — Hapus video (khusus admin)
