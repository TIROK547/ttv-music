# tynx hosting

Netlify serves the player, landing page, privacy page and service worker. It proxies
`/api/*` and `/admin` to the backend. The backend checks the originating site on
writes. Keep `SITE_URL=https://music.tirok.ir` and
`ALTERNATE_SITE_URL=https://ttv-music.netlify.app` on both backend providers.
Browser sessions and offline libraries are separate on each hostname.

The Cloudflare Worker in this directory is designed for the proxied
`music.tirok.ir/*` route. It forwards API and admin requests directly to
`API_ORIGIN` and serves the frontend from `FRONTEND_ORIGIN`
(`https://ttv-music.netlify.app`). It caches public
static assets only. Never apply a blanket cache rule to the API, authorization
headers, redirects or session cookies. The previous DNS record is a DNS-only
CNAME from `music` to `32a79e8997de9884.vercel-dns-017.com`.

## Deploy and verify

Run commands from the repository root. Set `BACKEND_ORIGIN` to the desired
HTTPS origin without a trailing slash. Keep it consistent with `netlify.toml`
and `deploy/wrangler.toml`. A static build uses the public account-mode shell
and needs no database, Telegram or S3 credentials.

```sh
python -m scripts.build_frontend
npx netlify-cli deploy --prod --dir dist --no-build
curl --fail --silent --show-error --output /dev/null https://ttv-music.netlify.app/listen
node --test tests/edge.test.mjs
npx wrangler deploy --config deploy/wrangler.toml
```

Activate proxying on the music DNS record only after the Worker route is installed.
Check HTTPS, `/listen`, `/api/account`, `/api/catalog`, and a media redirect.
Two GETs to the same static file at the same Cloudflare location should yield
`X-TTV-Cache: MISS` then `HIT`. Confirm that anonymous catalog requests exclude
private channels. The API returns a weak ETag for fully imported catalogs.
Send it as `If-None-Match` on the next poll. When it changes, the client can
also send its comma-separated `X-Catalog-Parts` hashes and merge only the
channels the server explicitly identifies as unchanged. A missing channel must
be discarded. Never merge across account changes.

## Playback devices

The player opens a same-origin WebSocket at `/api/devices` after sign-in.
Use the Cloudflare route to Railway, or serve the app directly with Uvicorn.
For other entry points the reverse proxy must support WebSocket upgrades.
Keep the public origin in `SITE_URL` or `ALTERNATE_SITE_URL`.

A single API process runs playback rooms in memory. Before using multiple
workers or replicas, set the same private `REDIS_URL` on all of them. Use a
dedicated Redis database per environment. Redis holds short-lived room
membership and routes commands to the workers serving the listener. It
expires rooms after 120 seconds without an update. Audio streams go directly
to the selected player. No database migration is needed.

To verify, open the player in two browsers with the same account. Start a
track in the first, open Playback devices in the second and select This device.
Check that the first player stops, displays progress and can pause the second.
Browsers that restrict autoplay may need a tap on Play at the destination.

## Storage and collection

Set `S3_PUBLIC_READ=1` for the deliberately public ParsPack bucket. This skips
signing and the private-bucket probe. App permissions control discovery.
Anyone with an object URL can fetch the file. The collector still requires
write credentials. Keep all secrets in the backend environment only.
Local `.env` and `.env.railway` are ignored by Git. Keep them owner-readable
only. Change any exposed keys in ParsPack and update both providers and local
files before revoking the old key.

New installations use `tynx-collector`. Production already runs `ttv-music-collector`. Update that job with `deploy/collector.sql` without creating a second schedule. The Vault entry
`ttv_collector_url` should point directly to the active backend's
`/api/internal/collect`, avoiding proxy timeouts. Its secret must match
`CRON_SECRET`. Apply [collector.sql](collector.sql) to an existing job.
The gate checks for work every 30 seconds, skips locked runs and allows idle
maintenance once per ten minutes. Unchanged newest pages skip full history
scans for up to 24 hours. Older edits or removals can lag until the next full
scan. Check both `net._http_response` and the backend logs since a successful
cron entry only indicates that the SQL ran.

## Returning to Vercel

1. Check the team's block and rolling usage before switching. The Railway
   database logins `ttv_rail_web` and `ttv_rail_sync` expire around January 23,
   2027 in Tehran. Verify with `pg_roles.rolvaliduntil`. Never use the
   temporary Railway database credentials as the permanent Vercel credentials.
2. Keep Vercel's original production secrets. Set the public-read flag and
   alternate origin above. Stage the tested backend with
   `vercel deploy --prod --skip-domain` using a clean deployment directory.
   Verify the deployment, then promote it and confirm the stable Vercel origin.
3. Switch both frontend configuration files and redeploy. Point the existing
   Vault collector URL to the stable Vercel origin. Keep exactly one collector
   scheduled. Verify the actual HTTP results, successful Telegram scans, media
   redirects, account operations and the two public hostnames.
4. Only after verification, stop Railway compute and retire the temporary
   logins. Keep the Railway project for rollback. If Vercel is still blocked,
   review the Railway usage and database login expiry before extending service.
