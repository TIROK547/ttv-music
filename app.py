import asyncio
import hashlib
import html
import ipaddress
import json
import logging
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import AnyHttpUrl

from library import Library, PublishedTrack, Track

LIBRARY_URL = os.getenv("LIBRARY_URL", "").strip()
SITE_NAME = os.getenv("SITE_NAME", "TTV Music").strip() or "TTV Music"
DEFAULT_THEME = os.getenv("DEFAULT_THEME", "terminal").strip().lower()
if DEFAULT_THEME not in ("terminal", "spotify", "cyberpunk", "study"):
    DEFAULT_THEME = "terminal"
FOOTER_TEXT = os.getenv("FOOTER_TEXT", "").strip()
FOOTER_LINKS = os.getenv("FOOTER_LINKS", "")  # "Label|https://url,Label 2|https://url2"
BASE = Path(__file__).resolve().parent
PAGE = (BASE / "templates" / "index.html").read_text(encoding="utf-8")
ASSET_VERSION = hashlib.sha256(
    (BASE / "static" / "style.css").read_bytes()
    + (BASE / "static" / "app.js").read_bytes()
).hexdigest()[:12]
MAX_USERS = max(0, int(os.getenv("MAX_USERS_PER_HOUR", "20")))
ON_VERCEL = os.getenv("VERCEL") == "1"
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
    def __init__(self, client: httpx.AsyncClient):
        self.client = client
        self.current: Library | None = None
        self.refresh_at = 0.0
        self.expires_at = 0.0
        self.lock = asyncio.Lock()

    async def get(self) -> Library | None:
        if not LIBRARY_URL:
            return None
        async with self.lock:
            if time.monotonic() >= self.refresh_at:
                try:
                    response = await self.client.get(LIBRARY_URL)
                    response.raise_for_status()
                    self.current = Library.model_validate_json(response.content)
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
    async with httpx.AsyncClient(timeout=5) as client:
        app.state.library = LibraryCache(client)
        yield


# ---- visitor limit: at most MAX_USERS distinct IPs active within the last hour ----
WINDOW = 3600
seen: dict[str, float] = {}  # ip -> last activity (memory only, never persisted)

BUSY_PAGE = """<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>busy</title><body style="background:#0b0905;color:#ffb000;font:16px/1.6 ui-monospace,Menlo,Consolas,monospace;padding:12vh 8vw">
<p>ttv-music:~$ connect</p><p>error: the server is at its hourly listener limit.</p>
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
        if scope["type"] != "http" or not MAX_USERS:
            return await self.app(scope, receive, send)
        h = dict(scope["headers"])
        peer = scope["client"][0] if scope.get("client") else ""
        forwarded = h.get(b"x-vercel-forwarded-for") if ON_VERCEL else None
        if forwarded:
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


async def get_library(request: Request) -> Library:
    library = await request.app.state.library.get()
    if library is None:
        raise HTTPException(
            503,
            "The music library is unavailable. Try again later.",
            headers={"Retry-After": "60", "Cache-Control": "no-store"},
        )
    return library


async def get_track(request: Request, tid: int) -> PublishedTrack:
    library = await get_library(request)
    track = library.tracks.get(tid)
    if track is None:
        raise HTTPException(404, "unknown track")
    return track


@app.get("/api/tracks", response_model=list[Track])
async def list_tracks(request: Request, response: Response):
    library = await get_library(request)
    response.headers["Cache-Control"] = "no-store"
    return sorted(library.tracks.values(), key=lambda track: track.id, reverse=True)


def media_redirect(url: AnyHttpUrl, *, download: bool = False) -> RedirectResponse:
    destination = str(url)
    if download and (url.host or "").endswith(".blob.vercel-storage.com"):
        # Older indexes still point to Blob, which sets Content-Disposition through this query parameter.
        destination = str(httpx.URL(destination).copy_set_param("download", "1"))
    # A temporary redirect preserves the browser's Range header for playback.
    return RedirectResponse(destination, headers={"Cache-Control": "no-store"})


@app.head("/api/stream/{tid}", include_in_schema=False)
@app.get("/api/stream/{tid}")
async def stream(request: Request, tid: int):
    track = await get_track(request, tid)
    return media_redirect(track.audio_url)


@app.head("/api/download/{tid}", include_in_schema=False)
@app.get("/api/download/{tid}")
async def download(request: Request, tid: int):
    track = await get_track(request, tid)
    return media_redirect(track.audio_url, download=True)


@app.head("/api/cover/{tid}", include_in_schema=False)
@app.get("/api/cover/{tid}")
async def cover(request: Request, tid: int):
    track = await get_track(request, tid)
    if track.cover_url is None:
        raise HTTPException(404, "no cover for this track")
    return media_redirect(track.cover_url)


@app.head("/api/download-all", include_in_schema=False)
@app.get("/api/download-all")
async def download_all(request: Request):
    library = await get_library(request)
    return media_redirect(library.archive_url, download=True)


@app.get("/", include_in_schema=False)
async def index(request: Request):
    library = await request.app.state.library.get()
    cfg = {
        "name": SITE_NAME,
        "channel": library.channel if library else "",
        "channelTitle": library.channel_title if library else "",
        "theme": DEFAULT_THEME,
        "footerText": FOOTER_TEXT,
        "footerLinks": parse_links(FOOTER_LINKS),
    }
    page = (
        PAGE.replace("{{SITE_NAME}}", html.escape(SITE_NAME))
        .replace("{{THEME}}", DEFAULT_THEME)
        .replace("{{V}}", ASSET_VERSION)
        .replace("{{CONFIG}}", json.dumps(cfg).replace("<", "\\u003c"))
    )
    return HTMLResponse(page, headers={"Cache-Control": "no-cache"})


app.mount("/static", StaticFiles(directory=BASE / "static"), name="static")
