# Deploying Carrel

## The owner's server (current)

- Host: Hostinger VPS `srv1375409` (KVM 2, Ubuntu 24.04 with Dokploy), SSH alias `srv1375409`.
- Dokploy: https://dokploy.oddrationale.com → project **carrel** → compose app **carrel** (`carrel-zq0v0e`).
- Source: `git@github.com:oddrationale/carrel.git`, branch `main`, compose file `./docker-compose.yml`, pulled with the read-only deploy key "Dokploy (srv1375409)" (Dokploy SSH key `carrel-github-deploy`).
- Domain: https://carrel.187-77-30-6.sslip.io → service `server`, port 3000, Let's Encrypt.
- Env (set in Dokploy, copy kept at `~/.config/carrel/deploy.env` on the dev machine, never committed): `PUBLIC_URL`, `SESSION_SECRET`, `POSTGRES_*`, `SOURCES_PATH=/srv/carrel/sources`, `TZ`.
- Watched folders live on the VPS under `/srv/carrel/sources` (mounted at `/data/sources`). Copy books there (e.g. `rsync -av ~/Books/ srv1375409:/srv/carrel/sources/my-books/`) and they import automatically; or press Scan now in Settings → Sources.
- Library copy and database are Docker volumes (`carrel-library`, `carrel-db`).

## Redeploy

Push to `main`, then Dokploy → carrel → Deploy (or `POST /api/compose.deploy` with the Dokploy API key). Auto-deploy on push is off.

## Moving to your own domain

Add a DNS A record (e.g. `carrel.oddrationale.com → 187.77.30.6`), add the domain in Dokploy (service `server`, port 3000, HTTPS, Let's Encrypt), change `PUBLIC_URL`, redeploy. The Android app asks for the server URL on first launch; sign out and reconnect to change it.

## Anywhere else

```sh
cp .env.example .env    # fill in PUBLIC_URL, SESSION_SECRET, POSTGRES_PASSWORD, SOURCES_PATH
docker compose up -d --build
```
Put a reverse proxy with HTTPS in front of port 3000 (see `docker-compose.override.example.yml` to publish it locally).
