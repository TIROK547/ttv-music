# TTV Music

A Vercel-ready version of [TT Music](https://github.com/TIROK547/tt-music) for playing music posted in a public Telegram channel.
It keeps the searchable library, four player themes, and one-click zip download.

- **Player:** FastAPI on Vercel and plain HTML, CSS, and JavaScript. Audio, covers, and the zip are served directly from public S3 storage such as ParsPack.
- **Sync:** one GitHub Actions job reads the channel with [Telethon](https://docs.telethon.dev), uploads new media, and publishes the updated library. The player does not need Telegram credentials or a writable disk.

## Features

- Streams audio from a Telegram channel, with cover art when the posts have it
- Next track is preloaded, so songs change without a wait
- Search, sort, favorites (saved in the browser), shuffle, repeat, keyboard shortcuts, lock-screen controls
- `GET /api/download-all` downloads every track as one zip
- Responsive: phones, tablets, laptops and big screens, portrait and landscape
- Per-instance visitor limit (default 20 distinct visitors per hour)
- Configurable branding, default theme, and footer links

## Deploy to Vercel

1. [Import `TIROK547/ttv-music` into Vercel](https://vercel.com/new). Use the repository root and the **FastAPI** framework preset with the default build settings.
2. Create an S3 bucket dedicated to this app. In [ParsPack Cloud Storage](https://my.parspack.com/), set the bucket to **Public** in its [access settings](https://docs.parspack.com/cloud-storage/access-level-management-of-buckets/). Copy the bucket name, HTTPS endpoint, and S3 access keys from the panel. The sync key needs to list, read, upload (including multipart uploads), and delete objects in this bucket. The index, audio, covers, and zip are accessible to anyone with their URLs. ParsPack serves these at `https://<endpoint>/<bucket>/<object-key>`.
3. Get your Telegram `api_id` and `api_hash` at [my.telegram.org](https://my.telegram.org) under **API development tools**. Generate a session just for this repo, so the original TT Music installation can keep using its own session:

   ```bash
   python -m venv .venv && source .venv/bin/activate
   pip install -r scripts/requirements-sync.txt
   python login.py
   ```

4. In GitHub, open **Settings → Secrets and variables → Actions**. Add these repository **secrets**:

   | Secret | Value |
   |---|---|
   | `API_ID`, `API_HASH` | Telegram API credentials |
   | `TG_SESSION` | The value printed by `login.py`, without the `TG_SESSION=` prefix |
   | `S3_ACCESS_KEY_ID` | S3 Access Key from the storage panel |
   | `S3_SECRET_ACCESS_KEY` | S3 Secret Key from the storage panel |

   On the **Variables** tab, add:

   | Variable | Value |
   |---|---|
   | `CHANNELS` | Comma-separated public Telegram channel usernames, e.g. `tirok_words,second_channel` |
   | `CHANNEL` | Single-channel fallback for existing workflows |
   | `S3_ENDPOINT_URL` | HTTPS endpoint, e.g. `https://c123456.parspack.net` |
   | `S3_BUCKET` | Bucket name, e.g. `c123456` |
   | `S3_REGION` | S3 signing region; defaults to `ir` for ParsPack |

5. Open [**Actions → Sync Telegram library**](https://github.com/TIROK547/ttv-music/actions/workflows/sync-library.yml), select **Run workflow** on `main`, and wait for it to finish. The first run copies the whole library and builds the zip. Copy a `LIBRARY_URL` value from the **Publish library to S3** log. Each channel has its own published index and ZIP.
6. Add that URL as `LIBRARY_URL` under the Vercel project's **Settings → Environment Variables**, and set `CHANNELS` to the same list as in Actions. The app resolves the other indexes in the same bucket. Then **redeploy**, open the deployment and play a track.

When migrating from Vercel Blob, reuse the existing `CHANNEL` and Telegram secrets. The first S3 sync imports the library from Telegram. Replace the old `LIBRARY_URL` after that sync succeeds. The workflow uses the S3 secrets in place of `BLOB_READ_WRITE_TOKEN`. Vercel uses the public index URL and the optional channel list.

The job checks for channel changes hourly and can be run manually for an immediate update. New tracks appear without a Vercel redeploy. GitHub may disable scheduled workflows in public repos after 60 days without repo activity; re-enable the workflow from the Actions tab if needed.

Allow roughly four times the total audio size plus room for growth. The tracks and one zip take about twice the audio size, and successive updates can temporarily retain three zips. Keep object versioning off for a dedicated music bucket so deleted snapshots free space. Check ParsPack's [traffic allowance](https://docs.parspack.com/cloud-storage/cloud-consumption-charts/) for streaming and zip downloads.

## Run locally without Docker

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt python-dotenv
cp .env.example .env
# Set LIBRARY_URL in .env to the index URL from the sync job.
uvicorn app:app --reload --env-file .env
```
Open http://127.0.0.1:8000. With the same `.env`, `docker compose up -d --build` also serves the player on that address.

## Configuration

Player settings are environment variables in Vercel, or in `.env` for local runs.

| Variable | Default | What it does |
|---|---|---|
| `LIBRARY_URL` | required for playback | Public `index.json` URL printed by the sync job. With `CHANNELS`, use an S3 URL ending in `/ttv-music/<channel>/index.json`. |
| `CHANNELS` | uses one index if unset | Comma-separated public Telegram channel usernames synced to the same S3 bucket |
| `SITE_NAME` | `TTV Music` | Page title, header, and boot text. In the terminal theme it becomes `ttv-music:~$`, in cyberpunk `TTV//MUSIC` |
| `DEFAULT_THEME` | `terminal` | `terminal`, `spotify`, `cyberpunk` or `study`. Visitors can switch, and their choice is remembered |
| `FOOTER_TEXT` | empty | Text shown in the footer |
| `FOOTER_LINKS` | empty | Footer links as `Label\|URL`, comma separated. Only `http(s)` links are accepted |
| `MAX_USERS_PER_HOUR` | `20` | Distinct visitors (by IP) allowed per function instance within a rolling hour; use `0` to disable |
| `SITE_ADDRESS` | `music.tirok.ir` | Domain for the optional Caddy service |

Example footer:

```
FOOTER_TEXT=built by TIROK
FOOTER_LINKS=GitHub|https://github.com/TIROK547,Portfolio|https://portfolio.tirok.ir
```

Which posts show up: audio files in the channel (what Telegram calls "music"). Voice notes and plain documents are not included.

## HTTPS when self-hosting

Vercel provides HTTPS for Vercel deployments. The options below apply to Docker deployments on your own host.

### Option A: self-signed wildcard certificate (works for `*.tirok.ir`)

```bash
./scripts/make-cert.sh tirok.ir          # creates certs/fullchain.pem and certs/privkey.pem
docker compose --profile https up -d --build
```

This starts Caddy on ports 80 and 443 in front of the app, using your certificate for `SITE_ADDRESS`.
The certificate covers `*.tirok.ir` and `tirok.ir` and is valid for 825 days.

A self-signed certificate is encrypted but **not trusted by browsers**, so visitors see a warning unless:

- the domain is behind Cloudflare with SSL mode **Full** (not "Full (strict)"), where Cloudflare shows a trusted certificate to visitors and accepts yours from the server, or
- you import `fullchain.pem` into the trust store of each device that should open the site without a warning.

For a trusted certificate with no warnings, use Let's Encrypt (Option B).

### Option B: you already run a reverse proxy

Keep the app on `127.0.0.1:8000` and proxy to it. With Caddy on the host:

```
music.tirok.ir {
    reverse_proxy 127.0.0.1:8000
}
```
Caddy then gets a free, trusted Let's Encrypt certificate automatically (DNS must point at the server and ports 80 and 443 must be open). With a self-signed certificate on the host, add `tls /path/fullchain.pem /path/privkey.pem` inside the site block.

The visitor limit reads the real client IP from `X-Forwarded-For`, which Caddy sets. If you use another proxy, make sure it sets that header, and keep port 8000 bound to `127.0.0.1` so nobody can reach the app directly and fake it.

## Themes and customizing

- **terminal** (default): amber phosphor on black, CRT scanlines, block-character visualizer.
- **spotify**: dark grey with green accents, rounded cards, backdrop tinted by the cover art. It borrows the feel, not the exact design.
- **cyberpunk**: neon city skyline, rain, ring and wave visualizers, glitching title.
- **study**: soft dusk colors, a slowly turning cover, almost no controls.

The theme buttons are in the header, and `T` cycles through them.

To change colors or add a theme, edit `static/style.css`. Each theme is a block of CSS variables at the top (`[data-theme=study]{ ... }`) plus a few layout overrides further down. A new theme also needs an entry in the `TH` object near the top of `static/app.js` (heading text, visualizer modes) and a button in `templates/index.html`.

## Visitor limit

Each running player instance accepts at most `MAX_USERS_PER_HOUR` distinct IPs within a rolling hour. A visitor keeps their slot while they are active. Anyone new beyond the limit gets a 503 page with a retry time. Notes:

- The list lives in memory, resets on cold starts, and is independent across Vercel function instances.
- It counts IPs, so people behind one network (a family, an office) count as one visitor.
- Background refreshes from an idle open tab do not keep a slot alive.
- Direct public storage downloads do not go through the player limit.

## API

| Endpoint | Description |
|---|---|
| `GET /` | The player page |
| `GET /api/tracks` | Track list (JSON) |
| `GET /api/stream/{id}` | Redirect to the audio stream, with byte ranges for seeking |
| `GET /api/download/{id}` | Redirect to download one track |
| `GET /api/cover/{id}` | Redirect to the cover thumbnail, when the post has one |
| `GET /api/download-all` | Redirect to the prebuilt zip of every track |

## Keyboard shortcuts

`Space` play/pause, `N`/`P` next/previous, `Left`/`Right` seek 10s, `Up`/`Down` volume, `M` mute, `S` shuffle, `R` repeat, `F` favorite, `V` visualizer, `T` theme, `/` search, `?` help.

## Project layout

```
app.py              FastAPI player, library cache, media redirects, visitor limit
library.py          Published library and track metadata
login.py            One-time helper that prints TG_SESSION
scripts/sync_library.py  Telegram sync and archive publishing
.github/workflows/sync-library.yml  Scheduled and manual sync
vercel.json         FastAPI deployment configuration
templates/index.html  page template (site name and config are injected by the server)
static/style.css    all themes and responsive rules
static/app.js       player, visualizers, themes
scripts/make-cert.sh  self-signed wildcard certificate
Caddyfile.example   optional HTTPS front door (docker compose --profile https)
Dockerfile, docker-compose.yml, requirements.txt, .env.example
certs/              TLS files (git-ignored)
```

## Troubleshooting

- **Invalid or expired `TG_SESSION`:** run `python login.py` again and update the GitHub secret with the value after `TG_SESSION=`.
- **S3 URLs return `403` without credentials:** set the dedicated ParsPack bucket to **Public** in its bucket settings, then start a fresh workflow run.
- **Library unavailable:** confirm the sync job succeeded, `LIBRARY_URL` is the public index URL from its log, and you redeployed after adding it to Vercel.
- **Empty track list:** confirm `CHANNELS` or `CHANNEL` points to a public channel the Telegram account can read and that it contains music posts. Voice notes and plain documents are ignored.
- **503 "hourly listener limit":** raise `MAX_USERS_PER_HOUR`, or wait for the retry time shown.
- **No visualizer movement on iPhone/iPad:** expected. The animation there is simulated because reading real audio can stop playback when the screen locks.

## Notes

Only share music you have the right to share. This project streams whatever the channel contains and does not check licenses.
