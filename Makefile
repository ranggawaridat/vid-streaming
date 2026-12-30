.PHONY: caddy-reload docker-up cloudflared-tunnel

caddy-reload:
	docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile

docker-up:
	docker compose up -d --build