# tynx

[GitHub repository](https://github.com/TIROK547/tynx)

See [live hosting and rollback](deploy/README.md) for the Netlify frontend, Cloudflare route, temporary Railway API, public ParsPack setting and Supabase scheduler. The private-storage instructions below describe the default configuration.

A Vercel-ready version of [TT Music](https://github.com/TIROK547/tt-music) for playing music from Telegram channels.
It includes a searchable player, public Explore playlists, optional accounts, and ZIP downloads for featured channels.

- **Player:** FastAPI on Vercel and plain HTML, CSS, and JavaScript. In account mode, Supabase Postgres stores the channel catalog and account data, and a private S3 bucket serves audio, covers, and ZIPs through short-lived signed URLs.
- **Collector:** Supabase Cron calls the FastAPI worker on Vercel. [Telethon](https://docs.telethon.dev) discovers tracks and artwork first. Postgres keeps the import queue, and the worker uploads audio to private S3 one track at a time.

## Features

- Streams audio from one or more configured Telegram channels with cover art when available
- Shows track names and Telegram thumbnails while audio is importing. Ready tracks play immediately, and requesting a pending track moves it to the front of the audio queue.
- Uses artwork embedded in the audio when it is at least as large as the Telegram thumbnail
- Uses Telegram channel photos by default. Channel owners can upload a replacement, and signed-in listeners can set their own profile image.
- Next track is preloaded, so songs change without a wait
- Search, sort, track likes and like counts, shuffle, repeat, keyboard shortcuts, lock-screen controls
- Open the full-screen player from the dock or the current track
- Use **Lyrics** and **Focus** separately or together in the full-screen player. Tap in Focus to reveal the controls for five seconds. Double-click synced lyrics to read the full text.
- In **Settings → Playback**, choose a title font, preview lyrics transitions, or select a visualizer. Title fonts leave the original lyrics typography and Persian Vazirmatn text intact.
- Visualizers appear behind the full-screen player. Choose **Blob** for a soft glow that grows with the sound level. Devices without audio analysis use the fallback animation and volume setting. Reduced motion keeps the glow still.
- Each channel playlist has its own search, sort order and Liked filter. Start a track there to play from that selection. Filters are kept for the current page session, independently of the Library.
- Track menu for Play next, Download, sharing, and blacklisting a song or its singer. Manage the blacklist in **Settings → Playlist**.
- Playback settings for a sleep timer and a 0–15 second crossfade
- Switch between **Library**, **For You**, and **Discover** with a tap or a swipe on mobile. Follow channels from either browse list or a tynx invite link. In **Library → Channels**, select the followed channels you want to play together.
- Download individual tracks or get ZIPs for featured channels from Discover or Settings
- Responsive: phones, tablets, laptops and big screens, portrait and landscape
- Optional username/password accounts with verified email recovery, channel requests, privacy controls, and account deletion
- Listening profile with links to recent and top tracks, listening streaks, session history, and follower totals for your channels
- In-app notifications for approved channel requests and new music from followed channels you enable
- Per-instance visitor limit (default 20 distinct visitors per hour)
- Configurable branding, default theme, and footer links

## Enable accounts and managed channels

1. Create a Supabase project and apply the SQL files in [`supabase/migrations/`](supabase/migrations/) in filename order in its SQL Editor, or through your linked Supabase CLI. The application uses the private `music` schema via Postgres. Leave that schema out of the Supabase Data API's exposed schemas.
2. Create a **private**, dedicated S3-compatible bucket with object versioning off. Use the provider's regular HTTPS endpoint and allow cross-origin `GET` and `HEAD` from your player origin for browser audio playback. In the app environment, set `SUPABASE_DB_URL` (Supabase **Transaction pooler**, with `sslmode=require`), `SITE_URL` (the exact public origin), and `S3_ENDPOINT_URL`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and optionally `S3_REGION`. Use a key scoped to this bucket with read, list, write, and delete access for the collector. Setting `SUPABASE_DB_URL` makes Supabase the channel source; `LIBRARY_URL` is no longer needed.
3. Set up [the Vercel collector](#schedule-the-vercel-collector).
4. Open **Profile** and create your account with a username and password. Give it admin access once from the SQL Editor:

   ```sql
   update music.users set is_admin = true where username = 'your_username';
   ```

   Open **[Admin](https://music.tirok.ir/admin)** directly, or open `/admin` on your own deployment. Add existing Telegram channels or approve requests, assign an owner, and select **Normal** or **Featured**. The collector picks up approved channels on its scheduled runs.
5. To enable optional password recovery, set `RESEND_API_KEY` and `RECOVERY_FROM` (an address on your verified Resend domain) in the app environment. Users can supply an optional email during sign-up or add it in **Settings → Account**, where they can also change their username, change their password, or sign out. Username/password sign-up works without mail configuration. A saved email can be used for recovery after verification.

To request a channel, sign in and open **Profile → Your channels**. Paste a public Telegram username, a `t.me/username` link, or an invite link such as `t.me/+…`. The request shows **Awaiting review** in both Profile and **Admin → Channels**. In Admin, use **Check data** to queue a Telegram scan that counts tracks, duration, and audio size from metadata. The page shows progress and the final totals as the scheduled collector processes the request. Set the status to **Approved** and save to notify the requester. Track names and covers appear as the collector discovers them. Audio becomes playable as each upload finishes.

For private Telegram channels, the Telegram account used to create `TG_SESSION` must already be a channel member. Check that the requester should have access before approving. The music starts private. After approval, its current owner can publish it for anyone to play on tynx or make it private again under **Profile → Your channels**. An admin can change the **Owner** in the channel settings. Keep the Telegram invite valid until the first sync resolves it. The worker then saves the Telegram channel ID and clears the invite from the request.

Use **Profile → Your channels → Invite link** to share an approved public or private channel. Admins manage links for site-owned channels in **Admin**. Recipients sign in and accept the link to follow the channel. Accepting a link while the music is private grants access to that music on tynx. Public follows do not grant access after the music becomes private. Replacing or disabling a link stops future redemptions; listeners who already accepted a private invite keep access while they follow. Changing channel ownership or music visibility disables the previous link. tynx invites never reveal the Telegram invite.

For an existing deployment, add the old channels in Admin and run a sync into the private bucket before switching production to Supabase. If old copies were publicly accessible, remove or secure the old public objects and invalidate any CDN cache before relying on channel privacy. The managed sync does not modify the old bucket. An owner's visibility change or account deletion takes effect immediately for new app requests; already issued media URLs expire within five minutes, and deleted channels' storage objects are purged by the next successful sync. Making a channel private on tynx does not change its visibility on Telegram.

When reusing the existing bucket, set `TTV_LEGACY_BRIDGE` to the comma-separated IDs of the existing public channels during the cutover. The player reads their legacy indexes using signed URLs until the managed indexes are available. Verify signed playback before making the bucket private, then run a managed sync and remove `TTV_LEGACY_BRIDGE` after the channels have been imported.

Offline audio and cover art caching work in account mode too, with the audio size limit in **Settings → Storage**. While online, the app confirms access before using a saved copy and clears the cache when you sign out or switch accounts. Offline, saved audio and covers can be used without that check. Guest follows, likes, blacklist, and listening history stay in the browser; signing in starts a separate account library and syncs new listening activity. The signed-in profile displays up to the latest 200 sessions. Followed channel pages have a **Notify me** toggle. The **Notifications** inbox shows new tracks after discovery and records when they are read.

In `/admin`, listening time uses synced playback history. Active site time is estimated in 15-second increments for signed-in listeners while the player tab is visible and has seen activity in the past two minutes. Both channel and listener statistics are available from the dashboard.

## Schedule the Vercel collector

1. Get `API_ID` and `API_HASH` from [Telegram's API development tools](https://my.telegram.org). Install `requirements.txt` and run `python login.py` to generate a dedicated `TG_SESSION`. Set all three in the Vercel production environment.
2. Set `SUPABASE_SYNC_DB_URL` to the Supabase **Session pooler** (port 5432) or a direct Postgres connection with `sslmode=require`. The collector uses a session advisory lock so overlapping calls cannot upload tracks concurrently. Set a random `CRON_SECRET` with `openssl rand -hex 32`. Deploy with Vercel Fluid Compute enabled. Existing managed S3 indexes seed Postgres so their ready tracks stay playable during the switch.
3. In Supabase, enable the `pg_cron` and `pg_net` extensions. In Vault, create `ttv_collector_url` with the full production URL ending in `/api/internal/collect` and `ttv_collector_secret` with the same value as Vercel's `CRON_SECRET`. If Deployment Protection covers that URL, configure the scheduler with the project's automation bypass header.
4. For a new installation, schedule the call in the Supabase SQL Editor. If the collector is already scheduled, update it with [collector.sql](deploy/collector.sql) instead. Use `* * * * *` if your Supabase Postgres version supports only minute intervals.

   ```sql
   select cron.schedule('tynx-collector', '30 seconds', $job$
     select net.http_get(
       url := target.decrypted_secret,
       headers := jsonb_build_object('Authorization', 'Bearer ' || secret.decrypted_secret),
       timeout_milliseconds := 125000
     )
     from vault.decrypted_secrets target
     cross join vault.decrypted_secrets secret
     where target.name = 'ttv_collector_url' and secret.name = 'ttv_collector_secret';
   $job$);
   ```

[Supabase Cron](https://supabase.com/docs/guides/cron/quickstart) can run this schedule with Vercel Hobby. To check the first run, inspect Vercel's function logs and `net._http_response` in Supabase. An overlapping call reports `{"busy":true}`. An approved playlist stays available while a worker is importing audio or refreshing its metadata.

The collector checks up to four ready tracks per run. For public channels it searches Deezer and the [Apple Search API](https://performance-partners.apple.com/search-api) for the title and lead artist, then checks the artist, recording version and duration. It uses Deezer artwork and Apple Music song IDs when available. It keeps existing [MusicBrainz](https://musicbrainz.org/doc/MusicBrainz_API) credits and falls back to MusicBrainz and the [Cover Art Archive](https://musicbrainz.org/doc/Cover_Art_Archive/API) for unmatched tracks. Private channels use only the existing MusicBrainz and Cover Art Archive lookups.

Spotify opens a direct link from MusicBrainz when available. Otherwise it searches by title and artist. Neither path requires Spotify API credentials. The lyrics player tries an album and duration lookup in LRCLIB before searching by title and artist.

The importer preserves the original Supabase tags and audio. It stores verified credits and separate S3 artwork under `data.official`. Existing public tracks get one new pass in the normal collection batches, even if an earlier lookup set a future retry date. Failed lookups retry after ten minutes and public metadata refreshes after thirty days.

For featured channels, the Vercel worker builds ZIPs up to 64 MiB after the whole playlist is ready. Existing ZIP links stay available until a replacement is published. To refresh larger ZIPs, run `python -m scripts.collect` on a machine with the same collector environment and sufficient temporary disk space. It shares the database lock with Vercel.

Profile and channel image uploads accept JPEG, PNG, and WebP up to 2 MB and 12 megapixels. The app stores a 256×256 JPEG. To restore a channel's Telegram photo, use **Profile → Your channels → Channel image → Use Telegram image**.

## Use a published S3 index without accounts

The legacy mode can still serve public S3 indexes through `LIBRARY_URL`. To publish or refresh one, run `python -m scripts.sync_library` with `API_ID`, `API_HASH`, `TG_SESSION`, the S3 variables in [`.env.example`](.env.example), and `CHANNELS` set in the shell. To build ZIPs, set `FEATURED_CHANNELS` to a comma-separated subset. The command prints each `LIBRARY_URL`. Put one URL in Vercel along with the same `CHANNELS` and `FEATURED_CHANNELS`, then deploy. Public indexes and their media can be read by anyone with the URLs.

## Run locally without Docker

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt python-dotenv
cp .env.example .env
# Set LIBRARY_URL in .env to the index URL from the sync job.
uvicorn app:app --reload --env-file .env
```
Open http://127.0.0.1:8000. With the same `.env`, `docker compose up -d --build` also serves the player on that address.

For automated checks, install `requirements.txt` and run `python -m unittest discover -s tests`. Set `TTV_TEST_DATABASE_URL` to a disposable Postgres database with the migration applied to include the account and channel integration test.

## Configuration

Player settings are environment variables in Vercel, or in `.env` for local runs.

| Variable | Default | What it does |
|---|---|---|
| `S3_PREFIX` | `tynx` for new buckets | Set the same value on the player, sync worker and collector. Existing deployments default to `ttv-music`. Changing this setting does not move media. |
| `LIBRARY_URL` | required for playback | Public `index.json` URL printed by the sync job. With `CHANNELS`, use an S3 URL ending in `/tynx/<channel>/index.json`. |
| `CHANNELS` | uses one index if unset | Comma-separated public Telegram channel usernames synced to the same S3 bucket |
| `SITE_NAME` | `tynx` | Site name in the page title and navigation |
| `DEFAULT_THEME` | `system` | `dark`, `light`, `system`, `terminal`, `spotify`, `cyberpunk`, `study`, `arcade`, `minecraft`, `omarchy`, `windows11`, or `vicecity`. Visitors can switch, and their choice is remembered |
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

## Settings and listening history

Open **Settings** for Appearance, Playback, Playlist, and Storage. Use **Explore** to follow public playlists and **Settings → Playlist** to choose which follows are currently active. To request or manage a channel, sign in and open **Settings → Account**.
The `T` shortcut also cycles through the themes. Terminal uses warm amber
controls and pixel art for missing cover images. Spotify uses a cover gallery
and floating player.
Cyberpunk uses a synth display and angled tabs. Study has a paper-like layout
with serif headings. Arcade uses an amber cabinet, a marquee, and a pixel equalizer.

Open **…** in the library or Now Playing to play a track next, download it,
share its link and QR code, or blacklist it. Selecting another track to play
next replaces the current selection.

For tracks with verified credits, **View in…** opens a choice of
Apple Music, Spotify, SoundCloud, YouTube Music, and Telegram. Telegram opens the original
post when available. The collector saves direct streaming links
from the recording when available. Otherwise, the selected service opens a
search for the official title and artist. Unmatched tracks keep **View in
Telegram** when the original message is available.

Under **Playback** in Settings, start or cancel a sleep timer and set the
automatic crossfade length. Crossfade starts at Off and is unavailable on iOS.
A shared track is playable even if its channel is outside the recipient's
library selection, as long as that channel is still configured on the server.

**Profile** shows playback time, recent plays, listening streaks, your rotation, and session history. Guest history stays on that device. A signed-in profile uses your account's history across devices. Cover art is saved as it loads when the storage host allows cross-origin GET requests. **Settings → Storage → Clear cache** removes stored audio, cover art, lyrics, and library copies while keeping your settings and activity.

## Visitor limit

Each running player instance accepts at most `MAX_USERS_PER_HOUR` distinct IPs within a rolling hour. A visitor keeps their slot while they are active. Anyone new beyond the limit gets a 503 page with a retry time. Notes:

- The list lives in memory, resets on cold starts, and is independent across Vercel function instances.
- It counts IPs, so people behind one network (a family, an office) count as one visitor.
- Background refreshes from an idle open tab do not keep a slot alive.
- Direct public storage downloads do not go through the player limit.

## API

Pass `?channel=<username>` to target a channel. The public track list includes all public channels if omitted. The web player in managed mode uses `GET /api/catalog` for its catalog and `/api/media/...` for media with account permissions; a private channel is accessible only to its owner. Stream, cover, download and ZIP routes default to the first accessible channel when no channel is given.

| Endpoint | Description |
|---|---|
| `GET /` | The player page |
| `GET /admin` | Standalone administration for administrator accounts |
| `GET /api/tracks` | Track list with channel usernames (JSON) |
| `GET /api/stream/{id}` | Redirect to the audio stream, with byte ranges for seeking |
| `GET /api/lyrics/{id}?channel=<username>` | Find lyrics for the track in LRCLIB (JSON) |
| `GET /api/download/{id}` | Redirect to download one track |
| `GET /api/share-qr/{id}?channel=<username>` | PNG QR code for the public track link |
| `GET /api/cover/{id}` | Redirect to the cover thumbnail, when the post has one |
| `GET /api/download-all` | Redirect to a featured channel's prebuilt ZIP, when available |

## Keyboard shortcuts

`Space` play/pause, `N`/`P` next/previous, `Left`/`Right` seek 10s, `Up`/`Down` volume, `M` mute, `S` shuffle, `R` repeat, `F` like, `V` visualizer, `T` theme, `/` search, `?` help.

On touch screens, swipe up on the player dock to open the full-screen player. Swipe down on its header or artwork to return to the dock. Swipe left or right on the dock or artwork for the next or previous track.

On mobile, swipe left or right across the main page to move between **Home**, **Library**, **For You**, and **Discover**. The hamburger menu offers the same destinations. Shared track links still open directly in the library.

## Project layout

Browse the [player screenshots](screenshots/) for examples of synced lyrics, search, channel discovery, and playback settings.

```
app.py              FastAPI player, library cache, media redirects, visitor limit
accounts.py         Account, listening activity, channel and admin API
storage.py          Signed URLs for private storage
supabase/migrations/  Supabase Postgres schema
library.py          Published library and track metadata
lyrics.py           LRCLIB lookup, recording matching, and LRC parsing
login.py            One-time helper that prints TG_SESSION
scripts/sync_library.py  Telegram sync and archive publishing
scripts/collect.py       Vercel metadata collector and audio queue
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
- **Library unavailable:** in account mode, check the Vercel collector logs and confirm the channel is approved. In legacy mode, verify the public `LIBRARY_URL` and redeploy after changing it.
- **Empty track list:** confirm `CHANNELS` or `CHANNEL` points to a public channel the Telegram account can read and that it contains music posts. Voice notes and plain documents are ignored.
- **503 "hourly listener limit":** raise `MAX_USERS_PER_HOUR`, or wait for the retry time shown.
- **No visualizer movement on iPhone/iPad:** expected. The animation there is simulated because reading real audio can stop playback when the screen locks.

## Notes

Only share music you have the right to share. This project streams whatever the channel contains and does not check licenses.
