import asyncio
import hashlib
import hmac
import html
import io
import ipaddress
import json
import logging
import os
import re
import time
from collections import OrderedDict
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
import qrcode
from qrcode.image.pure import PyPNGImage

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import AnyHttpUrl
from starlette.datastructures import URL
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

from accounts import (
    Admin, ChannelId, DB, CHANNEL_ACCESS, INVITE_ONLY, PRIVACY_POLICY_VERSION, RECOVERY, api, database, follow_state,
    frontend_url, limit, one, optional_user, rows, same_origin,
)
from avatars import avatar_response
from devices import DeviceHub, devices
from library import ChannelTrack, Library, PublishedTrack
from lyrics import find_lyrics
from storage import PrivateMedia, channel_prefix

LIBRARY_URL = os.getenv("LIBRARY_URL", "").strip()
DATABASE_URL = os.getenv("SUPABASE_DB_URL", "").strip()
CHANNELS = tuple(dict.fromkeys(
    part.strip().lstrip("@").lower()
    for part in os.getenv("CHANNELS", "").split(",") if part.strip()
))
FEATURED_CHANNELS = {part.strip().lstrip("@").lower() for part in os.getenv("FEATURED_CHANNELS", "").split(",") if part.strip()}
LEGACY_BRIDGE_CHANNELS = frozenset(
    channel.strip().lower() for channel in os.getenv("TTV_LEGACY_BRIDGE", "").split(",") if channel.strip()
)
if any(not re.fullmatch(r"[a-z0-9_]+", channel) for channel in CHANNELS):
    raise ValueError("CHANNELS must contain Telegram channel usernames")


def configured_libraries() -> tuple[dict[str | None, str], str]:
    if not CHANNELS:
        return ({None: LIBRARY_URL} if LIBRARY_URL else {}), ""
    reference = httpx.URL(LIBRARY_URL)
    prefix, _, suffix = reference.path.rpartition("/ttv-music/")
    legacy, _, filename = suffix.partition("/")
    if not reference.host or not re.fullmatch(r"[a-z0-9_]+", legacy) or filename != "index.json":
        raise ValueError("CHANNELS needs an S3 LIBRARY_URL ending in /ttv-music/<channel>/index.json")
    return {
        channel: str(reference.copy_with(path=f"{prefix}/ttv-music/{channel}/index.json"))
        for channel in CHANNELS
    }, legacy


LIBRARY_URLS, LEGACY_CHANNEL = ({}, "") if DATABASE_URL else configured_libraries()
SITE_NAME = os.getenv("SITE_NAME", "").strip()
if not SITE_NAME or SITE_NAME.casefold() in {"tirok music", "ttv music", "ttv-music", "ttv", "tynx"}:
    SITE_NAME = "tynx"
WORDMARK = (
    '<svg class="wordmark" viewBox="5 8 156 64" fill="currentColor" role="img" aria-label="tynx">'
    '<use href="/static/icon.svg?v={{V}}#wordmark"/></svg>'
    if SITE_NAME == "tynx" else html.escape(SITE_NAME)
)
DEFAULT_THEME = os.getenv("DEFAULT_THEME", "system").strip().lower()
if DEFAULT_THEME not in ("dark", "light", "system", "terminal", "spotify", "cyberpunk", "study", "arcade", "minecraft", "omarchy", "windows11", "vicecity"):
    DEFAULT_THEME = "system"
FOOTER_TEXT = os.getenv("FOOTER_TEXT", "").strip()
FOOTER_LINKS = os.getenv("FOOTER_LINKS", "")  # "Label|https://url,Label 2|https://url2"
BASE = Path(__file__).resolve().parent
PAGE = (BASE / "templates" / "index.html").read_text(encoding="utf-8")
LANDING_PAGE = (BASE / "templates" / "landing.html").read_text(encoding="utf-8")
ADMIN_PAGE = (BASE / "templates" / "admin.html").read_text(encoding="utf-8")
PRIVACY_PAGE = (BASE / "templates" / "privacy.html").read_text(encoding="utf-8")
COOKIE_NOTICE = (BASE / "templates" / "cookie-notice.html").read_text(encoding="utf-8")
ASSET_VERSION = hashlib.sha256(
    (PAGE + LANDING_PAGE + ADMIN_PAGE + PRIVACY_PAGE + COOKIE_NOTICE + PRIVACY_POLICY_VERSION).encode() + b"".join(
        (BASE / "static" / name).read_bytes()
        for name in ("landing.css", "landing.js", "landing-records.js", "style.css", "listener.css", "glass.js", "app.js", "devices.js", "community.js", "forms.js", "feed.js", "admin.js", "sw.js", "icon.svg", "icon.png")
    )
).hexdigest()[:12]
MAX_USERS = max(0, int(os.getenv("MAX_USERS_PER_HOUR", "20")))
ON_VERCEL = os.getenv("VERCEL") == "1"
COLLECT_PATH = "/api/internal/collect"
logger = logging.getLogger(__name__)


def parse_links(raw: str) -> list[dict]:
    out = []
    for part in raw.split(","):
        label, _, url = part.partition("|")
        label, url = label.strip(), url.strip()
        if label and url.lower().startswith(("http://", "https://")):
            out.append({"label": label, "url": url})
    return out


class LibraryCache:
    def __init__(self, client: httpx.AsyncClient, url: str, channel: str | None, media=None):
        self.client = client
        self.url = url
        self.channel = channel
        self.media = media
        self.current: Library | None = None
        self.refresh_at = 0.0
        self.expires_at = 0.0
        self.lock = asyncio.Lock()

    async def get(self) -> Library | None:
        async with self.lock:
            if time.monotonic() >= self.refresh_at:
                try:
                    response = await self.client.get(self.media.signed(self.url) if self.media else self.url)
                    response.raise_for_status()
                    library = Library.model_validate_json(response.content)
                    if self.channel is not None and library.channel != self.channel:
                        raise ValueError("library channel does not match configuration")
                    self.current = library
                except (httpx.HTTPError, httpx.InvalidURL, ValueError) as error:
                    logger.warning(
                        "Could not refresh the music library: %s", type(error).__name__,
                    )
                    self.refresh_at = time.monotonic() + 10
                else:
                    now = time.monotonic()
                    self.refresh_at = now + 60
                    self.expires_at = now + 600
            if time.monotonic() >= self.expires_at:
                return None
            return self.current


@asynccontextmanager
async def lifespan(app: FastAPI):
    pool = AsyncConnectionPool(DATABASE_URL, open=False, min_size=1 if os.getenv("RAILWAY_SERVICE_ID") else 0, max_size=5, timeout=5,
                               kwargs={"row_factory": dict_row, "autocommit": True, "prepare_threshold": None}) if DATABASE_URL else None
    app.state.db = pool
    app.state.track_cache = OrderedDict()
    app.state.track_locks = [asyncio.Lock() for _ in range(16)]
    app.state.media = PrivateMedia() if pool else None
    async with httpx.AsyncClient(timeout=5) as client:
        app.state.http = client
        app.state.libraries = {
            channel: LibraryCache(client, url, channel) for channel, url in LIBRARY_URLS.items()
        }
        if pool:
            app.state.devices = DeviceHub(os.getenv("REDIS_URL"))
            async with pool, app.state.devices.run():
                yield
            if app.state.media.client is not None:
                app.state.media.client.close()
        else:
            yield


# ---- visitor limit: at most MAX_USERS distinct IPs active within the last hour ----
WINDOW = 3600
seen: dict[str, float] = {}  # ip -> last activity (memory only, never persisted)

BUSY_PAGE = """<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>busy</title><body style="background:#0b0905;color:#ffb000;font:16px/1.6 ui-monospace,Menlo,Consolas,monospace;padding:12vh 8vw">
<p>tynx:~$ connect</p><p>error: the server is at its hourly listener limit.</p>
<p>try again in about {m} minute(s).</p>"""


def client_ip(peer: str, xff: str) -> str:
    try:
        a = ipaddress.ip_address(peer)
        if (a.is_private or a.is_loopback) and xff:
            return xff.split(",")[0].strip()
    except ValueError:
        pass
    return peer


class UserLimit:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not MAX_USERS or scope["path"] in {COLLECT_PATH, "/privacy", "/healthz"}:
            return await self.app(scope, receive, send)
        h = dict(scope["headers"])
        peer = scope["client"][0] if scope.get("client") else ""
        forwarded = h.get(b"x-vercel-forwarded-for") if ON_VERCEL else None
        if os.getenv("RAILWAY_SERVICE_ID"):
            # This counter is a soft capacity limit only. Netlify and Cloudflare
            # can rotate proxy addresses within a single page of artwork.
            ip = peer
            for name in (b"x-nf-client-connection-ip", b"cf-connecting-ip", b"x-real-ip"):
                try:
                    ip = str(ipaddress.ip_address(h.get(name, b"").decode("ascii")))
                    break
                except ValueError:
                    continue
        elif forwarded:
            ip = forwarded.decode().split(",")[0].strip()
        else:
            ip = client_ip(peer, h.get(b"x-forwarded-for", b"").decode())
        poll = h.get(b"x-poll") == b"1"  # background refreshes don't keep a slot alive
        now = time.time()
        for k in [k for k, v in seen.items() if now - v > WINDOW]:
            del seen[k]
        if ip in seen:
            if not poll:
                seen[ip] = now
        elif len(seen) >= MAX_USERS:
            wait = int(min(seen.values()) + WINDOW - now) + 1
            hdr = {"Retry-After": str(wait)}
            if scope["path"].startswith("/api/"):
                r = JSONResponse({"error": "busy", "retry_after": wait}, 503, hdr)
            else:
                r = HTMLResponse(
                    BUSY_PAGE.replace("{m}", str(max(1, wait // 60))), 503, hdr
                )
            return await r(scope, receive, send)
        elif not poll:
            seen[ip] = now
        await self.app(scope, receive, send)


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None)
app.add_middleware(UserLimit)
app.include_router(api)
app.websocket("/api/devices")(devices)


@app.get("/healthz", include_in_schema=False)
async def health():
    return {"ok": True}


@app.middleware("http")
async def cache_policy(request, call_next):
    response = await call_next(request)
    if DATABASE_URL and request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(RequestValidationError)
async def validation_error(_request, error):
    return JSONResponse({"detail": [
        {key: issue[key] for key in ("loc", "msg", "type")} for issue in error.errors()
    ]}, status_code=422)


def unavailable() -> HTTPException:
    return HTTPException(
        503,
        "The music library is unavailable. Try again later.",
        headers={"Retry-After": "60", "Cache-Control": "no-store"},
    )


CHANNEL_COLUMNS = f"""
    c.id, c.generation, c.title, c.visibility, c.tier, c.avatar_revision, {INVITE_ONLY} as invite_only,
    i.generation is not null as imported, i.title as telegram_title, i.photo_url, i.archive_url
    """
VISIBLE_CHANNELS = f"""
    from music.channels c left join music.imports i using (generation)
    where {CHANNEL_ACCESS}
    """
account_connection = asynccontextmanager(database)


def managed_cache(request, channel, prefix):
    key = f"{prefix}/index.json"
    caches = request.app.state.libraries
    slot = (channel, prefix == f"ttv-music/{channel}")
    if slot not in caches or caches[slot].url != key:
        caches[slot] = LibraryCache(request.app.state.http, key, channel, request.app.state.media)
    return caches[slot]


async def read_tracks(request, generation, track_id):
    async with account_connection(request) as db:
        query = "select id, data from music.import_tracks where generation = %s"
        params = (generation,)
        if track_id is not None:
            query += " and id = %s"
            params += (track_id,)
        entries = await rows(db, query + " order by id desc", params)
    return {item["id"]: PublishedTrack.for_player(item["data"]) for item in entries}


async def catalog_tracks(request, generation, revision):
    # Access is checked on every request. Never cache user data or permissions.
    state = request.app.state
    async with state.track_locks[hash(generation) % len(state.track_locks)]:
        cache = state.track_cache
        hit = cache.get(generation)
        if hit and hit[0] == revision:
            cache.move_to_end(generation)
            return hit[1]
        tracks = await read_tracks(request, generation, None)
        cache[generation] = (revision, tracks)
        cache.move_to_end(generation)
        while len(cache) > 64:
            cache.popitem(last=False)
        return tracks


async def managed_library(request, row, track_id=None, *, include_tracks=True):
    channel = row["id"]
    prefix = channel_prefix(channel, row["generation"])
    if row["imported"]:
        tracks = {}
        if include_tracks:
            if "revision" in row:
                tracks = await catalog_tracks(request, row["generation"], row["revision"])
            else:
                tracks = await read_tracks(request, row["generation"], track_id)
        return Library(channel=channel, channel_title=row["telegram_title"], tracks=tracks,
                       photo_url=row["photo_url"], archive_url=row["archive_url"]), prefix
    library = await managed_cache(request, channel, prefix).get()
    if library is None and row["visibility"] == "public" and channel in LEGACY_BRIDGE_CHANNELS:
        prefix = f"ttv-music/{channel}"
        library = await managed_cache(request, channel, prefix).get()
    return library, prefix


async def visible_channel(request, db, channel, *, include_avatar=False):
    user = await optional_user(request, db) if request.url.path.startswith("/api/media/") else None
    columns = CHANNEL_COLUMNS + (", c.avatar_image" if include_avatar else "")
    user_id = user["id"] if user else None
    row = await one(db, f"select {columns} {VISIBLE_CHANNELS} and (%s::text is null or c.id = %s) order by c.id limit 1",
                     (user_id, user_id, channel, channel))
    if not row:
        raise HTTPException(404, "unknown channel")
    return row


async def get_library(request: Request, channel: str | None, track_id=None, *, include_tracks=True) -> Library:
    if DATABASE_URL:
        async with account_connection(request) as db:
            channel_row = await visible_channel(request, db, channel)
        request.state.channel = channel_row
        library, request.state.media_prefix = await managed_library(
            request, channel_row, track_id, include_tracks=include_tracks,
        )
        if library is None:
            raise unavailable()
        return library

    caches = request.app.state.libraries
    if not caches:
        raise unavailable()
    if CHANNELS and channel is not None and channel not in caches:
        raise HTTPException(404, "unknown channel")
    cache = caches[channel] if CHANNELS and channel is not None else next(iter(caches.values()))
    library = await cache.get()
    if library is None:
        raise unavailable()
    if channel is not None and library.channel != channel:
        raise HTTPException(404, "unknown channel")
    return library


async def get_track(request: Request, tid: int, channel: str | None) -> PublishedTrack:
    library = await get_library(request, channel, tid)
    track = library.tracks.get(tid)
    if track is None:
        raise HTTPException(404, "unknown track")
    return track


@app.get("/api/share-qr/{tid}")
@app.get("/api/media/share-qr/{tid}")
async def share_qr(request: Request, tid: int, channel: str):
    await get_track(request, tid, channel)
    link = URL(frontend_url(request)).include_query_params(track=f"{channel}:{tid}")
    image = qrcode.make(str(link), image_factory=PyPNGImage, box_size=8)
    buffer = io.BytesIO()
    image.save(buffer)
    return Response(buffer.getvalue(), media_type="image/png")


@app.get("/api/lyrics/{tid}")
@app.get("/api/media/lyrics/{tid}")
async def track_lyrics(
    request: Request, response: Response, tid: int, channel: str,
    duration: float = Query(0, ge=0, le=86400),
):
    track = await get_track(request, tid, channel)
    try:
        async with asyncio.timeout(18):
            result = await find_lyrics(request.app.state.http, track.title, track.artist, track.duration or duration,
                                       album=track.official.album if track.official else "")
    except (TimeoutError, httpx.HTTPError, ValueError) as error:
        retry = error.response.headers.get("Retry-After") if isinstance(error, httpx.HTTPStatusError) else None
        headers = {"Retry-After": retry} if retry else None
        raise HTTPException(503, "Lyrics service temporarily unavailable", headers=headers) from error
    lifetime = 300 if result["status"] == "missing" else 3600
    response.headers["Cache-Control"] = f"private, max-age={lifetime}"
    return result


@app.get("/api/tracks", response_model=list[ChannelTrack])
async def list_tracks(request: Request, response: Response, channel: str | None = None):
    if channel is not None:
        libraries = [await get_library(request, channel)]
    elif DATABASE_URL:
        async with account_connection(request) as db:
            catalog = await rows(db, f"select {CHANNEL_COLUMNS} {VISIBLE_CHANNELS} order by c.id", (None, None))
        libraries = await load_catalog(request, catalog, response)
    else:
        results = await asyncio.gather(*(cache.get() for cache in request.app.state.libraries.values()))
        libraries = [library for library in results if library is not None]
        if not libraries:
            raise unavailable()
        missing = [channel for channel, library in zip(CHANNELS, results) if library is None]
        if missing:
            response.headers["X-Unavailable-Channels"] = ",".join(missing)
    response.headers["Cache-Control"] = "no-store"
    return tracks_from(libraries)


def tracks_from(libraries):
    items = [
        {
            **track.model_dump(), "channel": library.channel, "ready": track.audio_url is not None,
            "platform_links": track.official.platform_links if track.official else None,
            "credits_revision": track.official.recording_id if track.official else "",
            "cover_revision": hashlib.sha256(str(track.cover_url).encode()).hexdigest()[:12] if track.cover_url else "",
        }
        for library in libraries for track in library.tracks.values()
    ]
    return sorted(items, key=lambda track: track["date"], reverse=True)


async def load_catalog(request, catalog, response, unchanged=()):
    results = await asyncio.gather(*(
        managed_library(request, row, include_tracks=row["id"] not in unchanged) for row in catalog
    ))
    missing = []
    libraries = []
    for row, (library, _) in zip(catalog, results):
        row.pop("revision", None)
        row["title"] = row["title"] or (library.channel_title if library else "")
        row["archive"] = bool(library and library.archive_url and row["tier"] == "featured")
        row["importing"] = library is None or bool(row["imported"] and not row["telegram_title"])
        row["avatar"] = row["avatar_revision"] or (
            hashlib.sha256(str(library.photo_url).encode()).hexdigest()[:12] if library and library.photo_url else ""
        )
        for field in ("generation", "imported", "telegram_title", "photo_url", "archive_url", "avatar_revision"):
            row.pop(field)
        if library is None:
            missing.append(row["id"])
        else:
            libraries.append(library)
    if missing:
        response.headers["X-Unavailable-Channels"] = ",".join(missing)
    return libraries


@app.get("/api/catalog")
async def list_catalog(request: Request, response: Response):
    async with account_connection(request) as db:
        user = await optional_user(request, db)
        user_id = user["id"] if user else None
        catalog = await rows(db, f"""
            select {CHANNEL_COLUMNS},
                (select md5(coalesce(string_agg(t.id::text || ':' || t.xmin::text, ',' order by t.id), ''))
                 from music.import_tracks t where t.generation = c.generation) as revision,
                c.telegram_channel_id::text as telegram_channel_id,
                c.visibility = 'public' or coalesce(c.owner_id = %s, false) as can_view_followers,
                (select count(*) from music.follows f where f.channel_id = c.id) as follower_count
            {VISIBLE_CHANNELS} order by c.tier, c.id
            """, (user_id, user_id, user_id))
        follows = await follow_state(db, user_id) if user_id else []
        likes = {(row["channel_id"], row["track_id"]): row["count"] for row in await rows(db, """
            select channel_id, track_id, count(*) from music.favorites
            where channel_id = any(%s) group by channel_id, track_id order by channel_id, track_id
            """, ([row["id"] for row in catalog],))}
    # Only imported channels have a reliable database revision. Legacy S3
    # indexes continue to use their existing expiry and refresh policy.
    parts = {}
    for row in catalog:
        if row["imported"]:
            counts = [(tid, n) for (channel, tid), n in likes.items() if channel == row["id"]]
            version = (ASSET_VERSION, row["generation"], row["revision"], counts)
            parts[row["id"]] = hashlib.sha256(json.dumps(version, default=str).encode()).hexdigest()[:32]
    if len(parts) == len(catalog):
        state = json.dumps([ASSET_VERSION, user_id, catalog, follows, parts], default=str)
        etag = 'W/"' + hashlib.sha256(state.encode()).hexdigest() + '"'
        if request.headers.get("if-none-match") == etag:
            return Response(status_code=304, headers={"ETag": etag})
        response.headers["ETag"] = etag
    known = set(request.headers.get("x-catalog-parts", "").split(","))
    unchanged = [key for key, version in parts.items() if version in known]
    libraries = await load_catalog(request, catalog, response, unchanged)
    tracks = [ChannelTrack.model_validate(track | {"like_count": likes.get((track["channel"], track["id"]), 0)})
              for track in tracks_from(libraries)]
    return {"channels": catalog, "tracks": tracks, "parts": parts, "unchanged": unchanged,
            "listener": str(user_id) if user_id else None, "follows": follows}


def media_redirect(request: Request, url: AnyHttpUrl, *, download: bool = False) -> RedirectResponse:
    destination = str(url)
    if DATABASE_URL:
        storage = request.app.state.media
        prefix = request.state.media_prefix
        try:
            key = storage.key(url, prefix)
            if prefix == f"ttv-music/{request.state.channel['id']}":
                folder = key.removeprefix(prefix + "/").partition("/")[0]
                if folder not in {"tracks", "avatar", "archives"}:
                    raise ValueError("Invalid legacy media folder")
        except ValueError as error:
            raise unavailable() from error
        destination = storage.signed(key, request.method)
    elif download and (url.host or "").endswith(".blob.vercel-storage.com"):
        # Older indexes still point to Blob, which sets Content-Disposition through this query parameter.
        destination = str(httpx.URL(destination).copy_set_param("download", "1"))
    # A temporary redirect preserves the browser's Range header for playback.
    return RedirectResponse(destination, headers={"Cache-Control": "no-store"})


@app.get(COLLECT_PATH)
async def run_collector(request: Request):
    secret = os.getenv("CRON_SECRET")
    supplied = request.headers.get("authorization", "")
    if not secret or not hmac.compare_digest(supplied.encode(), f"Bearer {secret}".encode()):
        raise HTTPException(404, "Not found.")
    from scripts.collect import collect_once

    try:
        return JSONResponse(await collect_once(), headers={"Cache-Control": "no-store"})
    except Exception as error:
        logger.error("Collector tick failed (%s)", type(error).__name__)
        raise HTTPException(503, "Music collector unavailable.") from None


@app.api_route("/api/media/availability/{tid}", methods=["GET", "POST"], dependencies=[Depends(same_origin)])
async def track_availability(request: Request, tid: int, channel: str):
    track = await get_track(request, tid, channel)
    if track.audio_url is not None:
        return {"ready": True}
    if request.method == "POST":
        async with account_connection(request) as db:
            current = await visible_channel(request, db, channel)
            if current["generation"] != request.state.channel["generation"]:
                raise HTTPException(404, "unknown track")
            await limit(request, db, "track-priority", 40)
            await db.execute("""
                update music.import_tracks set requested_at = clock_timestamp(), retry_at = now()
                where generation = %s and id = %s and data->>'audio_url' is null
                and (requested_at is null or requested_at < now() - interval '90 seconds')
                """, (current["generation"], tid))
    return {"ready": False}


def audio_location(request, track, *, download=False):
    if track.audio_url is None:
        raise HTTPException(409, "This track is still being imported.", headers={"Retry-After": "5"})
    return media_redirect(request, track.audio_url, download=download)


@app.head("/api/stream/{tid}", include_in_schema=False)
@app.get("/api/stream/{tid}")
@app.api_route("/api/media/stream/{tid}", methods=["GET", "HEAD"])
async def stream(request: Request, tid: int, channel: str | None = None):
    track = await get_track(request, tid, channel)
    return audio_location(request, track)


@app.head("/api/download/{tid}", include_in_schema=False)
@app.get("/api/download/{tid}")
@app.api_route("/api/media/download/{tid}", methods=["GET", "HEAD"])
async def download(request: Request, tid: int, channel: str | None = None):
    track = await get_track(request, tid, channel)
    return audio_location(request, track, download=True)


@app.head("/api/cover/{tid}", include_in_schema=False)
@app.get("/api/cover/{tid}")
@app.api_route("/api/media/cover/{tid}", methods=["GET", "HEAD"])
async def cover(request: Request, tid: int, channel: str | None = None):
    track = await get_track(request, tid, channel)
    if track.cover_url is None:
        raise HTTPException(404, "no cover for this track")
    return media_redirect(request, track.cover_url)


@app.head("/api/avatar", include_in_schema=False)
@app.get("/api/avatar")
@app.api_route("/api/media/avatar", methods=["GET", "HEAD"])
async def avatar(request: Request, channel: str | None = None):
    if DATABASE_URL:
        async with account_connection(request) as db:
            row = await visible_channel(request, db, channel, include_avatar=True)
        return await managed_avatar(request, row)
    library = await get_library(request, channel, include_tracks=False)
    if library.photo_url is None:
        raise HTTPException(404, "no photo for this channel")
    return media_redirect(request, library.photo_url)


@app.api_route("/api/admin/channels/{channel}/avatar", methods=["GET", "HEAD"])
async def admin_channel_avatar(request: Request, channel: ChannelId, _admin: Admin, db: DB):
    row = await one(db, f"""
        select {CHANNEL_COLUMNS}, c.avatar_image
        from music.channels c left join music.imports i using (generation) where c.id = %s
        """, (channel,))
    if not row:
        raise HTTPException(404, "Channel not found.")
    return await managed_avatar(request, row)


async def managed_avatar(request, row):
    if row["avatar_image"]:
        return avatar_response(row["avatar_image"], request.method)
    request.state.channel = row
    library, request.state.media_prefix = await managed_library(request, row, include_tracks=False)
    if library is None:
        raise unavailable()
    if library.photo_url is None:
        raise HTTPException(404, "no photo for this channel")
    return media_redirect(request, library.photo_url)


@app.head("/api/download-all", include_in_schema=False)
@app.get("/api/download-all")
@app.api_route("/api/media/download-all", methods=["GET", "HEAD"])
async def download_all(request: Request, channel: str | None = None):
    library = await get_library(request, channel, include_tracks=False)
    if not library.archive_url or (DATABASE_URL and request.state.channel["tier"] != "featured"):
        raise HTTPException(404, "no archive for this channel")
    return media_redirect(request, library.archive_url, download=True)


def render_page(template):
    return (template.replace("{{COOKIE_NOTICE}}", COOKIE_NOTICE)
            .replace("{{WORDMARK}}", WORDMARK)
            .replace("{{THEME}}", DEFAULT_THEME)
            .replace("{{V}}", ASSET_VERSION)
            .replace("{{POLICY_VERSION}}", PRIVACY_POLICY_VERSION)
            .replace("{{SITE_NAME}}", html.escape(SITE_NAME)))


@app.get("/privacy", include_in_schema=False)
async def privacy_page():
    return HTMLResponse(render_page(PRIVACY_PAGE), headers={"Cache-Control": "no-cache"})


@app.get("/admin", include_in_schema=False)
async def admin_page(request: Request):
    status = 200
    view = "guest"
    if not DATABASE_URL:
        status, view = 503, "unavailable"
    else:
        async with account_connection(request) as db:
            user = await optional_user(request, db)
        if user:
            status, view = (200, "ready") if user["is_admin"] else (403, "denied")
    page = render_page(ADMIN_PAGE).replace("{{ADMIN_VIEW}}", view)
    return HTMLResponse(page, status_code=status, headers={
        "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer",
    })


@app.get("/", include_in_schema=False)
async def landing_page(request: Request):
    if "track" in request.query_params:
        return await index(request)
    page = render_page(LANDING_PAGE).replace("{{CATALOG}}", "catalog" if DATABASE_URL else "tracks")
    return HTMLResponse(page, headers={"Cache-Control": "no-cache"})


@app.get("/listen", include_in_schema=False)
async def index(request: Request):
    channels = [] if DATABASE_URL else [
        {"id": name, "title": "", "archive": name in FEATURED_CHANNELS, "tier": "featured" if name in FEATURED_CHANNELS else "normal"}
        for name in CHANNELS
    ]
    legacy = LEGACY_CHANNEL or (CHANNELS[0] if DATABASE_URL and CHANNELS else "")
    if not DATABASE_URL and not CHANNELS and LIBRARY_URL:
        library = await request.app.state.libraries[None].get()
        if library:
            legacy = library.channel
            channels = [{"id": legacy, "title": library.channel_title, "archive": bool(library.archive_url),
                         "tier": "featured" if library.archive_url else "normal"}]
    cfg = {
        "name": SITE_NAME,
        "channels": channels,
        "legacyChannel": legacy,
        "theme": DEFAULT_THEME,
        "footerText": FOOTER_TEXT,
        "footerLinks": parse_links(FOOTER_LINKS),
        "accounts": bool(DATABASE_URL),
        "recovery": bool(DATABASE_URL and RECOVERY),
        "privacyPolicyVersion": PRIVACY_POLICY_VERSION,
    }
    page = render_page(PAGE).replace("{{CONFIG}}", json.dumps(cfg).replace("<", "\\u003c"))
    return HTMLResponse(page, headers={"Cache-Control": "no-cache"})


@app.get("/sw.js", include_in_schema=False)
async def service_worker():
    return FileResponse(BASE / "static" / "sw.js", media_type="text/javascript", headers={"Cache-Control": "no-cache"})


@app.get("/manifest.webmanifest", include_in_schema=False)
async def web_manifest():
    return JSONResponse({
        "name": SITE_NAME,
        "short_name": SITE_NAME,
        "id": "/",
        "start_url": "/listen",
        "scope": "/",
        "display": "standalone",
        "background_color": "#15130f",
        "theme_color": "#15130f",
        "icons": [
            {"src": "/static/icon.svg", "sizes": "any", "type": "image/svg+xml"},
            {"src": "/static/icon.png", "sizes": "1024x1024", "type": "image/png"},
        ],
    }, media_type="application/manifest+json")


app.mount("/static", StaticFiles(directory=BASE / "static"), name="static")
