.PHONY: all run-all stop-all dev build lint up down logs go-init go-api go-worker docker-build docker-build-go clean

COMPOSE_ENV_FILE := $(if $(wildcard .env),--env-file .env,)
COMPOSE := docker compose $(COMPOSE_ENV_FILE) -f go-backend/docker-compose.yml

all: run-all

run-all:
	powershell -NoProfile -ExecutionPolicy Bypass -File scripts/run-all.ps1

stop-all:
	powershell -NoProfile -ExecutionPolicy Bypass -File scripts/stop-all.ps1

dev:
	npm run dev

build:
	npm run build

lint:
	npm run lint

up:
	$(COMPOSE) up -d

down:
	$(COMPOSE) down

logs:
	$(COMPOSE) logs -f

go-init:
	cd go-backend && go mod init vod-app || true
	cd go-backend && go get \
		github.com/go-chi/chi/v5 \
		github.com/go-chi/cors \
		github.com/jackc/pgx/v5/pgxpool \
		github.com/redis/go-redis/v9 \
		github.com/rabbitmq/amqp091-go \
		github.com/aws/aws-sdk-go-v2/config \
		github.com/aws/aws-sdk-go-v2/credentials \
		github.com/aws/aws-sdk-go-v2/service/s3 \
		github.com/google/uuid
	cd go-backend && go mod tidy

go-api:
	cd go-backend && go run ./cmd/api

go-worker:
	cd go-backend && go run ./cmd/worker

docker-build:
	docker build -t vid-web .

docker-build-go:
	docker build -f go-backend/Dockerfile.api -t vid-api ./go-backend
	docker build -f go-backend/Dockerfile.worker -t vid-worker ./go-backend

clean:
	rm -rf dist
