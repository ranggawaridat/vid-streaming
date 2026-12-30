.PHONY: caddy-reload cloudflared-tunnel

caddy-reload:
	docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile

cloudflared-tunnel:
	docker compose --profile temporary run --rm cloudflared
