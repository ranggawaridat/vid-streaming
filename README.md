# Vid — Video on Demand Streaming

Vid adalah aplikasi streaming video berbasis React/Vite, Go, PostgreSQL, Redis, RabbitMQ, FFmpeg, dan object storage S3-compatible.

Backend runtime sepenuhnya Go. Express/Node.js tidak digunakan. Node.js hanya dipakai sebagai build tool untuk menghasilkan frontend React static.

## Arsitektur

```text
Browser / PWA
   |
   v
Caddy :80/:443
   |
   v
Go Web Server :3000
   - menyajikan React static
   - auth admin
   - settings
   - catalog
   - analytics
   - HLS proxy
   - bridge ke Go API
   |
   v
Go API :8080
   - video metadata
   - presigned upload URL
   - progress
   - cancel/delete
   - playlist HLS
   - trigger transcoding
   |
   +--> PostgreSQL
   +--> Redis
   +--> RabbitMQ
   +--> S3-compatible storage
             |
             v
       Go Worker
             - mengambil raw MP4
             - FFmpeg -> HLS
             - upload .m3u8/.ts
             - update database ready
```

## Komponen

- **React/Vite**: frontend public/admin/PWA.
- **Go Web Server**: static hosting, `/api`, auth, settings, catalog, count, HLS proxy.
- **Go API**: video metadata, presigned upload, progress, cancel/delete, HLS.
- **Go Worker**: FFmpeg transcoding dan upload HLS.
- **PostgreSQL**: metadata/status video.
- **Redis**: progress/cancel signal.
- **RabbitMQ**: queue `video_transcode`.
- **S3-compatible**: raw MP4 dan HLS.
- **Caddy**: reverse proxy HTTP/HTTPS.

## Struktur

```text
.
├── src/                         React frontend
├── go-backend/
│   ├── cmd/
│   │   ├── api/main.go          Go API video
│   │   ├── web/main.go          Go web/API frontend server
│   │   └── worker/main.go       FFmpeg worker
│   └── internal/storage/s3.go
├── Dockerfile                   Node build stage + Go web runtime
├── docker-compose.yml
├── Caddyfile
├── .env.example
└── package.json
```

## Persyaratan

- Go 1.27+
- Node.js 22+ untuk build frontend
- Docker / Docker Compose
- FFmpeg pada worker container
- PostgreSQL, Redis, RabbitMQ
- S3-compatible storage

## Environment

Salin `.env.example` menjadi `.env`.

```bash
cp .env.example .env
```

### Go Web Server

| Variable | Default | Keterangan |
|---|---|---|
| `PORT` | `3000` | Port Go web server |
| `GO_API_URL` | `http://localhost:8080` | Go API video |
| `SESSION_SECRET` | random | Secret HMAC token |
| `ADMIN_PASSWORD` | kosong | Password admin |
| `DATA_DIR` | `./data` lokal, `/app/data` Docker | Catalog/settings JSON |
| `DIST_DIR` | `./dist` lokal, `/app/dist` Docker | React static |
| `PUBLIC_S3_URL` | kosong | Public S3 origin |
| `S3_ENDPOINT` | kosong | S3 endpoint |
| `S3_BUCKET` | kosong | Bucket |

### Go API / Worker

| Variable | Default | Keterangan |
|---|---|---|
| `DATABASE_URL` | localhost PostgreSQL | DSN PostgreSQL |
| `REDIS_ADDR` | `localhost:6379` | Redis |
| `RABBITMQ_URL` | localhost RabbitMQ | RabbitMQ AMQP |
| `S3_ENDPOINT` | `http://localhost:9000` | S3 internal |
| `PUBLIC_S3_URL` | sama dengan endpoint | Public S3 |
| `S3_ACCESS_KEY` | `minioadmin` | Access key |
| `S3_SECRET_KEY` | `minioadmin` | Secret key |
| `S3_BUCKET` | `videos` | Bucket |
| `S3_REGION` | `us-east-1` | Region |

## Menjalankan Lokal

### 1. Infrastruktur

```bash
docker compose up -d postgres redis rabbitmq
```

### 2. Go API

```bash
cd go-backend
go run ./cmd/api
```

### 3. Go Worker

```bash
cd go-backend
go run ./cmd/worker
```

### 4. Go Web/API Server

```bash
npm run dev:api
```

Server Go web berjalan pada `http://localhost:3000`.

### 5. Vite Frontend Dev

```bash
npm run dev
```

Vite berjalan pada `http://localhost:5173`. `/api` diproxy ke Go web pada port 3000.

Untuk production static:

```bash
npm run build
npm run start
```

`npm run start` menjalankan Go web server, bukan Express.

## Docker Compose

```bash
docker compose up -d --build
```

Service:

- `postgres`
- `redis`
- `rabbitmq`
- `api` — Go API
- `worker` — Go worker
- `web` — Go web server
- `caddy`

Web:

- `http://localhost` melalui Caddy
- `http://localhost:3000` langsung Go web

Docker `web` memakai Go runtime. Node hanya digunakan pada build stage untuk menghasilkan `dist`.

## Alur Upload

1. Admin login.
2. Frontend `POST /api/admin/videos/upload-url`.
3. Go web memanggil Go API `POST /videos/upload-url`.
4. Go API membuat DB record `pending` dan presigned PUT.
5. Browser upload raw MP4 langsung ke S3.
6. Frontend `POST /api/admin/videos` dengan `enqueue: true`.
7. Go web menyimpan metadata lokal dan memanggil Go API `POST /videos/:id/process`.
8. Go API publish RabbitMQ `video_transcode`.
9. Go worker mengambil raw.
10. FFmpeg menghasilkan HLS.
11. Worker upload `.m3u8`/`.ts`.
12. Worker update PostgreSQL `ready`.
13. Public catalog merge Go API ready + local ready.

## Playback HLS

Halaman watch menggunakan:

```text
/api/videos/:id/hls
```

Go web:

1. Memanggil Go API `/videos/:id/hls`.
2. Membaca playlist.
3. Mengganti URL segmen S3 dengan same-origin proxy.
4. Mengembalikan playlist `application/vnd.apple.mpegurl`.

Segmen diambil melalui:

```text
/api/videos/:id/hls-proxy?url=<encoded-s3-url>
```

Proxy membatasi URL ke origin `PUBLIC_S3_URL`/`S3_ENDPOINT` dan path `/<S3_BUCKET>/`.

## Count Tayangan

```text
POST /api/videos/:id/view
```

Count bertambah ketika halaman watch dibuka. Definisi saat ini:

- bukan unique visitor
- bukan “video benar-benar diputar”
- bukan durasi playback
- satu mount halaman watch dihitung sekali
- refresh/membuka ulang dihitung lagi
- rate limit 20 request/IP/video/60 detik

Jika local catalog masih `pending` tetapi Go API `ready`, Go web menyinkronkan status dari Go lalu menaikkan count.

## Frontend Routes

| Route | Keterangan |
|---|---|
| `/` | Beranda |
| `/koleksi` | Bookmark lokal |
| `/watch/:id` | Watch |
| `/admin` | Admin |

## Go Web API

Base URL: `http://localhost:3000`

### Auth

| Method | Endpoint | Auth | Keterangan |
|---|---|---|---|
| `GET` | `/api/auth/status` | - | Status auth |
| `POST` | `/api/auth/login` | - | Body `{password}` |
| `POST` | `/api/auth/logout` | Bearer | Revoke token |

### Settings

| Method | Endpoint | Auth | Keterangan |
|---|---|---|---|
| `GET` | `/api/settings` | - | Settings situs |
| `PATCH` | `/api/admin/settings` | Bearer admin | Update settings |

### Public Video

| Method | Endpoint | Auth | Keterangan |
|---|---|---|---|
| `GET` | `/api/videos` | - | Catalog ready |
| `GET` | `/api/videos/:id/hls` | - | Playlist HLS |
| `GET` | `/api/videos/:id/hls-proxy` | - | Proxy segmen S3 |
| `POST` | `/api/videos/:id/view` | - | Tambah count |

### Admin

| Method | Endpoint | Auth | Keterangan |
|---|---|---|---|
| `GET` | `/api/admin/videos` | Bearer admin | Semua video |
| `GET` | `/api/admin/queue` | Bearer admin | Queue/status |
| `GET` | `/api/admin/analytics` | Bearer admin | Analytics watch |
| `POST` | `/api/admin/videos/upload-url` | Bearer admin | Body `{title}` |
| `POST` | `/api/admin/videos` | Bearer admin | Create metadata |
| `POST` | `/api/admin/videos/:id/requeue` | Bearer admin | Requeue |
| `POST` | `/api/admin/videos/:id/cancel` | Bearer admin | Cancel |
| `PATCH` | `/api/admin/videos/:id` | Bearer admin | Update title/status |
| `DELETE` | `/api/admin/videos/:id` | Bearer admin | Delete video |

## Go API

Base URL: `http://localhost:8080`

| Method | Endpoint | Keterangan |
|---|---|---|
| `GET` | `/videos` | Ready; `?status=all` semua |
| `GET` | `/videos/:id` | Detail |
| `GET` | `/videos/:id/progress` | Progress Redis/DB |
| `GET` | `/videos/:id/hls` | Playlist HLS |
| `POST` | `/videos/upload-url` | Body `{title}`; pending + presigned PUT |
| `POST` | `/videos/:id/process` | Publish RabbitMQ |
| `POST` | `/videos/:id/cancel` | Cancel |
| `DELETE` | `/videos/:id` | Delete DB/raw/HLS |

Go API saat ini tidak memiliki auth middleware. Batasi Go API ke jaringan internal.

## Status

| Status | Keterangan |
|---|---|
| `pending` | Menunggu queue |
| `processing` | Sedang FFmpeg |
| `ready` | HLS tersedia |
| `failed` | Gagal |
| `canceled` | Dibatalkan |
| `draft` | Draft lokal |

## Build / Validasi

```bash
npm run lint
npm run build
cd go-backend
go test ./...
go vet ./...
```

`npm run lint` menjalankan TypeScript check.

`npm run build` menghasilkan React `dist`.

`go test ./...` menguji/compile seluruh Go package.

## Troubleshooting

### Browser tidak dapat memutar video

- `/api/videos/:id/hls` mengembalikan `200`
- Content-Type playlist adalah `application/vnd.apple.mpegurl`
- Go API video status `ready`
- `/hls-proxy` segmen mengembalikan `200`/`206`
- signed URL S3 masih valid

### Count tidak bertambah

- `POST /api/videos/:id/view` mengembalikan `200`
- Go API detail status `ready`
- rate limit belum 20 request/60 detik
- catalog local dapat disinkronkan

### CORS S3

Go web proxy menghindari CORS browser. Pastikan:

- `PUBLIC_S3_URL`/`S3_ENDPOINT` sesuai origin playlist
- `S3_BUCKET` sesuai bucket
- signed URL dapat dijangkau dari container `web`
- proxy URL tidak keluar dari origin/bucket yang diizinkan

### Worker tidak memproses

- PostgreSQL/Redis/RabbitMQ healthy
- worker container running
- queue `video_transcode` tersedia
- raw object ada pada bucket
- FFmpeg tersedia pada worker

## Keamanan

- Jangan commit `.env`, access key, secret key, password.
- Gunakan `SESSION_SECRET` kuat.
- Gunakan `ADMIN_PASSWORD` kuat.
- Batasi Go API ke internal network.
- Gunakan HTTPS/Caddy production.
- Jangan expose S3 secret ke browser.
- Presigned URL bersifat sementara.
