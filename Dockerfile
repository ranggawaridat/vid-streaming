FROM node:22-alpine AS frontend-builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps
COPY . .
RUN npm run build

FROM golang:1.27-alpine AS go-builder
WORKDIR /app
COPY go-backend/go.mod go-backend/go.sum ./
RUN go mod download
COPY go-backend ./
RUN CGO_ENABLED=0 GOOS=linux go build -o /web ./cmd/web

FROM alpine:3.20
RUN apk add --no-cache ca-certificates wget
WORKDIR /app
COPY --from=go-builder /web ./web
COPY --from=frontend-builder /app/dist ./dist
ENV DATA_DIR=/app/data
ENV DIST_DIR=/app/dist
ENV PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=5s --retries=30 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/api/settings || exit 1
CMD ["/app/web"]
