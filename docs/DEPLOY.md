# Deploying Carrel

## The owner's server (current)

- Host: Hostinger VPS `srv1375409` (KVM 2, Ubuntu 24.04 with Dokploy), SSH alias `srv1375409`.
- Dokploy: https://dokploy.oddrationale.com → project **carrel** → compose app **carrel** (`carrel-zq0v0e`).
- Source: `git@github.com:oddrationale/carrel.git`, branch `main`, compose file `./docker-compose.yml`, pulled with the read-only deploy key "Dokploy (srv1375409)" (Dokploy SSH key `carrel-github-deploy`).
- Domain: https://carrel.apps.oddrationale.com → service `server`, port 3000, Let's Encrypt (`*.apps.oddrationale.com` points at the VPS, so any app can get a name there). The old https://carrel.187-77-30-6.sslip.io still works until it's removed.
- Env (set in Dokploy, copy kept at `~/.config/carrel/deploy.env` on the dev machine, never committed): `PUBLIC_URL`, `SESSION_SECRET`, `POSTGRES_*`, `SOURCES_PATH=/srv/carrel/sources`, `TZ`.
- Watched folders live on the VPS under `/srv/carrel/sources` (mounted at `/data/sources`). Copy books there (e.g. `rsync -av ~/Books/ srv1375409:/srv/carrel/sources/my-books/`) and they import automatically; or press Scan now in Settings → Sources.
- Library copy and database are Docker volumes (`carrel-library`, `carrel-db`).

## Redeploy

Push to `main`, then Dokploy → carrel → Deploy (or `POST /api/compose.deploy` with the Dokploy API key). Auto-deploy on push is off.

## Moving to your own domain

Add a DNS A record (e.g. `carrel.oddrationale.com → 187.77.30.6`), add the domain in Dokploy (service `server`, port 3000, HTTPS, Let's Encrypt), change `PUBLIC_URL`, redeploy. The Android app asks for the server URL on first launch; sign out and reconnect to change it.

## Android app releases (Expo Build and Expo Update)

The app is sideloaded (no Play Store). Expo project: https://expo.dev/accounts/oddrationale/projects/carrel
(`576c1541-8592-4f1a-9e03-ff12270efeb2`, Free plan: 15 Android builds a month, low-priority queue).
Auth for both tasks: `EXPO_TOKEN`, else `~/.config/carrel/expo.token` (chmod 600, never committed).

- **New APK** (native changes, new dependencies with native code, `app.config.ts` changes, or a new
  version): bump `version` in `apps/mobile/package.json` and `android.versionCode` in
  `apps/mobile/app.config.ts` (the source of truth; `eas.json` uses `appVersionSource: local`), then
  `mise run apk:eas`. It builds the `production` profile (signed APK on channel `production`), waits,
  downloads it to `dist-apk/carrel-<version>-eas.apk` and checks it is signed with the release key.
  `mise run apk:eas -- preview` builds the `preview` profile (channel `preview`) instead.
- **Over-the-air update** (JS, styles, images only): `mise run update -- "what changed"` publishes to the
  `production` channel (`CHANNEL=preview` for preview builds). Installed apps check on launch, download
  in the background and switch on the next cold start, so it can take two launches to show up. Updates
  go only to builds whose runtime version matches: the runtime version is a fingerprint of the native
  project, so after a native change `eas update` publishes under a new fingerprint and older APKs keep
  their current code until they are updated.
- **Roll back** a bad update: `eas update:republish` an earlier update or `eas update:roll-back-to-embedded`
  (run from `apps/mobile`), or publish a fix.
- **Signing:** EAS uses the remote Android keystore "Carrel release key" for `org.carrel.app`, an upload
  of `~/.config/carrel/carrel-release.keystore` (cert SHA-256 `de6b8b8c…a67f159c`). To replace it, write
  a `credentials.json` in `apps/mobile` (git-ignored) and use `eas credentials -p android` →
  credentials.json → Upload; delete the file afterwards.
- **Fallback without Expo:** `mise run apk` builds the same signed APK locally into
  `dist-apk/carrel-<version>.apk`. It also follows the `production` update channel.

## Anywhere else

```sh
cp .env.example .env    # fill in PUBLIC_URL, SESSION_SECRET, POSTGRES_PASSWORD, SOURCES_PATH
docker compose up -d --build
```
Put a reverse proxy with HTTPS in front of port 3000 (see `docker-compose.override.example.yml` to publish it locally).
