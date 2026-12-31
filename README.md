# Vid — Video Minimalis

Vid adalah aplikasi streaming video berbasis React, Express/Node.js, Go, PostgreSQL, Redis, RabbitMQ, dan object storage S3-compatible. Aplikasi mendukung upload video, antrean transcoding FFmpeg menjadi HLS, playback HLS, analytics tayangan, autentikasi admin, pengaturan situs, serta tampilan PWA.

## Arsitektur

```text
Browser / PWA
   |
   | HTTP
   v
Caddy :80/:443 -> Express/Node :3000
                    |
                    | REST
                    v
               Go API :8080
                    |
       +------------+------------+
       |            |            |
 PostgreSQL      Redis      RabbitMQ
       |                         |
       +-----------+-------------+
                   |
              Go Worker
                   |
         FFmpeg -> HLS .m3u8/.ts
                   |
         S3-compatible storage
```

- **React/Vite**: UI publik, halaman watch, admin, upload, analytics, dan PWA.
- **Express/Node**: SPA hosting, auth admin, settings, katalog publik, analytics count, HLS proxy, serta bridge ke Go API.
- **Go API**: metadata video, presigned upload URL, progress, cancel, delete, playlist HLS, dan trigger transcoding.
- **Go Worker**: mengambil raw video, menjalankan FFmpeg, mengunggah hasil HLS ke object storage, lalu memperbarui database.
- **PostgreSQL**: metadata video/status.
- **Redis**: progress dan cancellation signal.
- **RabbitMQ**: antrean `video_transcode`.
- **S3-compatible**: raw MP4 dan hasil HLS.
- **Caddy**: reverse proxy HTTP/HTTPS ke Express.

## Teknologi

- React 19, TypeScript, Vite 8
- Express 4
- HLS.js
- Tailwind CSS 4
- Axios
- Go/Chi
- PostgreSQL 16
- Redis 7
- RabbitMQ
- FFmpeg
- AWS SDK Go untuk S3-compatible storage
- Docker Compose
- Caddy 2

## Struktur Proyek

```text
.
├── src/
│   ├── App.tsx                 # Routing SPA dan data katalog
│   ├── components/
│   │   ├── AdminPanel.tsx      # Admin, upload, queue, analytics
│   │   ├── HLSPlayer.tsx       # Pemutar HLS/HTML5
│   │   ├── UploadView.tsx      # Upload presigned
│   │   └── WatchView.tsx       # Watch + count tayangan
│   └── types/vod.ts
├── server.ts                   # Express API, auth, catalog, analytics
├── go-backend/
│   ├── cmd/api/main.go         # Go REST API
│   ├── cmd/worker/main.go      # FFmpeg worker
│   └── internal/storage/s3.go  # S3 client
├── docker-compose.yml
├── Caddyfile
├── .env.example
└── package.json
```

## Persyaratan

- Node.js 22 atau lebih baru
- npm
- Docker dan Docker Compose
- FFmpeg tersedia di worker container
- PostgreSQL/Redis/RabbitMQ dapat dijalankan melalui Compose
- Object storage S3-compatible:
  - MinIO untuk lokal
  - Backblaze B2/S3-compatible untuk produksi

## Konfigurasi Environment

Salin `.env.example` menjadi `.env`, lalu isi nilai yang sesuai.

```bash
cp .env.example .env
```

### Express/Node

| Variable | Default | Keterangan |
|---|---|---|
| `PORT` | `3000` | Port Express |
| `NODE_ENV` | `development` | `development` atau `production` |
| `SESSION_SECRET` | random | Secret JWT/session; produksi wajib diisi |
| `DISABLE_HMR` | `false` | Matikan HMR dev |
| `ADMIN_PASSWORD` | kosong | Password admin; wajib untuk `/admin` |
| `GO_API_URL` | `http://localhost:8080` | URL Go API |
| `GEMINI_API_KEY` | kosong | API key Gemini, jika digunakan |
| `APP_URL` | kosong | URL aplikasi |
| `DOMAIN` | `http://localhost` | Domain Caddy |
| `PUBLIC_S3_URL` | kosong | Public origin object storage |
| `S3_ENDPOINT` | kosong | Endpoint storage internal |
| `S3_BUCKET` | kosong | Nama bucket |

### Go API/Worker

| Variable | Default | Keterangan |
|---|---|---|
| `DATABASE_URL` | localhost PostgreSQL | DSN PostgreSQL |
| `REDIS_ADDR` | `localhost:6379` | Redis |
| `RABBITMQ_URL` | localhost RabbitMQ | AMQP URL |
| `S3_ENDPOINT` | `http://localhost:9000` | S3 endpoint internal |
| `PUBLIC_S3_URL` | sama dengan `S3_ENDPOINT` | Public endpoint untuk presign |
| `S3_ACCESS_KEY` | `minioadmin` | Access key |
| `S3_SECRET_KEY` | `minioadmin` | Secret key |
| `S3_BUCKET` | `videos` | Bucket |
| `S3_REGION` | `us-east-1` | Region |

### Docker Compose

| Variable | Default |
|---|---|
| `POSTGRES_USER` | `voduser` |
| `POSTGRES_PASSWORD` | `vodpassword` |
| `POSTGRES_DB` | `vod_db` |
| `RABBITMQ_DEFAULT_USER` | `voduser` |
| `RABBITMQ_DEFAULT_PASS` | `vodpassword` |
| `RABBITMQ_ERLANG_COOKIE` | `vid-rabbitmq-cookie` |

## Menjalankan Lokal

### 1. Jalankan infrastruktur

```bash
docker compose up -d postgres redis rabbitmq
```

### 2. Jalankan Go API dan Worker

```bash
cd go-backend
go run ./cmd/api
go run ./cmd/worker
```

Gunakan terminal terpisah untuk API dan worker.

### 3. Jalankan Express + React

```bash
npm install
npm run dev
```

URL default:

- Web/Express: `http://localhost:3000`
- Go API: `http://localhost:8080`
- RabbitMQ management: `http://localhost:15672`
- PostgreSQL: `localhost:5432`
- Redis: `localhost:6379`

## Menjalankan dengan Docker Compose

```bash
docker compose up -d --build
```

Service:

- `postgres`
- `redis`
- `rabbitmq`
- `api`
- `worker`
- `web`
- `caddy`

Web dapat diakses melalui:

- `http://localhost` melalui Caddy
- `http://localhost:3000` langsung ke Express

Untuk rebuild hanya web:

```bash
docker compose up -d --build web
```

## Alur Upload dan Transcoding

1. Admin membuka `/admin` dan login.
2. Frontend meminta presigned upload URL dari:
   - `POST /api/admin/videos/upload-url`
   - Node meneruskan ke Go `POST /videos/upload-url` jika Go aktif.
3. Browser mengunggah raw file langsung ke object storage menggunakan `PUT upload_url`.
4. Frontend menyimpan blob lokal untuk fallback browser.
5. Frontend membuat metadata melalui `POST /api/admin/videos` dengan `enqueue: true`.
6. Node membuat record pending dan memasukkan job ke antrean internal/Go.
7. Go API mengirim job ke RabbitMQ.
8. Worker mengambil raw MP4 dari S3.
9. FFmpeg menghasilkan HLS:
   - `index.m3u8`
   - `index0.ts`, `index1.ts`, dst.
10. Worker mengunggah hasil HLS ke bucket.
11. Worker memperbarui database menjadi `ready`.
12. Public catalog menampilkan video.
13. Halaman watch mengambil playlist dari `/api/videos/:id/hls`.
14. Node mengambil playlist Go dan mengganti URL segmen S3 dengan `/api/videos/:id/hls-proxy`.
15. HLS.js memutar playlist/segmen melalui same-origin proxy.

## Count Tayangan

Count tayangan dihitung ketika halaman watch dibuka:

```text
POST /api/videos/:id/view
```

Saat ini definisinya adalah “halaman watch dibuka”, bukan:

- unique visitor
- video benar-benar diputar
- playback mencapai durasi tertentu
- viewer unik per IP

Satu mount halaman watch dihitung sekali. Refresh atau membuka ulang halaman menghitung tayangan baru. Endpoint memiliki rate limit 20 request per IP/video per 60 detik.

Jika katalog lokal menyimpan video sebagai `pending` tetapi Go API menyatakan `ready`, endpoint count menyinkronkan status/metadata dari Go, lalu menaikkan count.

## Routing Frontend

| Route | Keterangan |
|---|---|
| `/` | Beranda/public catalog |
| `/koleksi` | Koleksi/bookmark lokal |
| `/watch/:id` | Halaman watch |
| `/admin` | Admin panel |

## Endpoint Express/Node

Base URL default: `http://localhost:3000`

### Auth

| Method | Endpoint | Auth | Keterangan |
|---|---|---|---|
| `GET` | `/api/auth/status` | - | Status auth admin |
| `POST` | `/api/auth/login` | - | Login; body `{password}` |
| `POST` | `/api/auth/logout` | Bearer | Logout/invalidate token |

Login berhasil mengembalikan token Bearer dan expiry. Token dikirim pada header:

```http
Authorization: Bearer <token>
```

### Settings

| Method | Endpoint | Auth | Keterangan |
|---|---|---|---|
| `GET` | `/api/settings` | - | Ambil settings situs |
| `PATCH` | `/api/admin/settings` | Bearer admin | Update settings situs |

### Public Video

| Method | Endpoint | Auth | Keterangan |
|---|---|---|---|
| `GET` | `/api/videos` | - | Catalog video ready; menggabungkan Go/local |
| `GET` | `/api/videos/:id/hls` | - | Playlist HLS Go yang telah ditulis ulang |
| `GET` | `/api/videos/:id/hls-proxy` | - | Proxy segmen S3 same-origin; query `url` |
| `POST` | `/api/videos/:id/view` | - | Tambah count tayangan |

Contoh playlist:

```text
GET /api/videos/593f35f6-48b9-419d-a1af-adcf108f3586/hls
```

Contoh proxy segmen:

```text
GET /api/videos/<id>/hls-proxy?url=<URL_S3_TERENCODE>
```

### Admin Video

| Method | Endpoint | Auth | Keterangan |
|---|---|---|---|
| `GET` | `/api/admin/videos` | Bearer admin | Catalog admin, termasuk status queue |
| `GET` | `/api/admin/queue` | Bearer admin | Status antrean internal/Go |
| `GET` | `/api/admin/analytics` | Bearer admin | Total watch dan watch per video |
| `POST` | `/api/admin/videos/upload-url` | Bearer admin | Presign upload; body `{title}` |
| `POST` | `/api/admin/videos` | Bearer admin | Create metadata; body video + `enqueue` |
| `POST` | `/api/admin/videos/:id/requeue` | Bearer admin | Requeue video |
| `POST` | `/api/admin/videos/:id/cancel` | Bearer admin | Cancel processing |
| `PATCH` | `/api/admin/videos/:id` | Bearer admin | Update title/status |
| `DELETE` | `/api/admin/videos/:id` | Bearer admin | Hapus metadata/object storage |

### SPA

| Method | Endpoint | Keterangan |
|---|---|---|
| `GET` | `*` | SPA fallback, hanya pada development/production non-API |

## Endpoint Go API

Base URL default: `http://localhost:8080`

### Public

| Method | Endpoint | Keterangan |
|---|---|---|
| `GET` | `/videos` | Catalog ready; `?status=all` untuk semua status |
| `GET` | `/videos/:id` | Detail video |
| `GET` | `/videos/:id/progress` | Progress Redis |
| `GET` | `/videos/:id/hls` | Playlist HLS dari object storage |

### Admin/Internal

Go API saat ini tidak memiliki auth middleware sendiri. Endpoint admin/internal sebaiknya hanya diakses dari Node/bridge atau jaringan internal.

| Method | Endpoint | Keterangan |
|---|---|---|
| `POST` | `/videos/upload-url` | Create pending DB record + presigned PUT |
| `POST` | `/videos/:id/process` | Trigger transcode; body `{raw_key}` |
| `POST` | `/videos/:id/cancel` | Cancel processing |
| `DELETE` | `/videos/:id` | Hapus DB/object HLS/raw |

Contoh request Go upload URL:

```json
POST /videos/upload-url
Content-Type: application/json

{"title":"Judul Video"}
```

Response:

```json
{
  "video_id": "uuid",
  "raw_key": "raw/uuid.mp4",
  "upload_url": "https://..."
}
```

Contoh trigger process:

```json
POST /videos/<id>/process
Content-Type: application/json

{"raw_key":"raw/<id>.mp4"}
```

## Response/Status Penting

| Status | Keterangan |
|---|---|
| `200` | Berhasil |
| `400` | Request/body/query tidak valid |
| `401` | Auth admin tidak valid |
| `404` | Video/resource tidak ditemukan |
| `429` | Rate limit auth/view terlampaui |
| `503` | Go API/storage/service tidak tersedia |

## Status Video

| Status | Keterangan |
|---|---|
| `pending` | Menunggu antrean |
| `processing` | Sedang transcoding |
| `ready` | HLS tersedia dan dapat diputar |
| `failed` | Transcoding gagal |
| `canceled` | Diproses dibatalkan |

## S3 / CORS

Playlist HLS berisi URL segmen S3 signed. Browser dapat mengalami CORS jika segmen S3 tidak mengizinkan origin aplikasi.

Node menyediakan `/api/videos/:id/hls-proxy` untuk menghindari CORS browser dengan mengambil segmen signed dari server Node. Proxy membatasi URL ke:

- origin `PUBLIC_S3_URL` atau `S3_ENDPOINT`
- path `/<S3_BUCKET>/`

Untuk produksi dengan S3/B2:

- bucket harus memiliki object S3-compatible yang benar
- signed URL harus valid
- `PUBLIC_S3_URL` harus sama dengan origin yang muncul pada playlist
- `S3_BUCKET` harus sesuai bucket
- CORS bucket dapat dikonfigurasi jika browser mengakses S3 langsung

## Build dan Validasi

```bash
npm run lint
npm run build
```

`npm run lint` menjalankan `tsc --noEmit`.

`npm run build` membuat output Vite ke `dist/`.

## Troubleshooting

### Browser menampilkan “Berkas video tidak dapat diputar”

Periksa:

- URL sumber adalah `/api/videos/:id/hls`
- playlist mengembalikan `Content-Type: application/vnd.apple.mpegurl`
- playlist berisi segmen `.ts`
- segmen proxy mengembalikan `206`/`200`
- Go API aktif
- video status Go API adalah `ready`

### Count tidak bertambah

Periksa:

- `POST /api/videos/:id/view` mengembalikan `200`
- Go API detail video mengembalikan `status: ready`
- katalog lokal dapat disinkronkan
- rate limit belum mencapai 20 request/60 detik
- browser tidak memblokir request

### HLS/CORS gagal

Periksa:

- `PUBLIC_S3_URL` dan `S3_ENDPOINT`
- `S3_BUCKET`
- signed URL segmen masih berlaku
- `/hls-proxy` mengembalikan `206`
- object storage dapat dijangkau dari container `web`

### Worker tidak memproses

Periksa:

- PostgreSQL healthy
- Redis healthy
- RabbitMQ healthy
- worker container running
- queue `video_transcode` tersedia
- FFmpeg tersedia pada worker
- raw object ada pada bucket

## Keamanan

- Jangan commit `.env`, access key, secret key, atau password.
- Gunakan `SESSION_SECRET` kuat pada produksi.
- Gunakan password admin kuat.
- Batasi Go API hanya ke jaringan internal jika memungkinkan.
- Gunakan HTTPS/Caddy pada produksi.
- Batasi CORS origin Go API.
- Jangan expose secret storage ke browser.
- Presigned upload URL bersifat sementara.

## Lisensi

Tambahkan lisensi proyek jika diperlukan.