.PHONY: caddy-reload cloudflared-tunnel docker-up

caddy-reload:
	docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile

cloudflared-tunnel:
	docker run --rm --add-host=host.docker.internal:host-gateway \
		cloudflare/cloudflared:latest \
		tunnel --no-autoupdate --url http://host.docker.internal:80

docker-up:
	docker compose up -d --build