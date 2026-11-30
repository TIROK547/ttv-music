import asyncio
import hashlib
import json
import mimetypes
import os
import re
import zipfile
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import BinaryIO
from urllib.parse import unquote, urlsplit

from telethon import TelegramClient, errors
from telethon.sessions import StringSession
from telethon.tl.types import Channel, InputMessagesFilterMusic, Message
from vercel import blob
from vercel.api import session

from library import Library, PublishedTrack

PART_SIZE = 32 * 1024 * 1024
CHUNK_SIZE = 1024 * 1024
TELEGRAM_DOWNLOAD_IDLE_TIMEOUT = 90
TELEGRAM_PROGRESS_INTERVAL = 15


def track_filename(title: str, artist: str, ext: str) -> str:
    label = f"{artist} - {title}" if artist else title
    safe = re.sub(r'[\\/:*?"<>|\x00-\x1f\x7f]+', "_", label).strip(" .")
    # Leave room for the extension and the prefix used for duplicate zip entries.
    safe = safe.encode("utf-8")[:200].decode("utf-8", errors="ignore").rstrip(" .")
    return (safe or "track") + ext


async def retry_upload(pathname: str, upload: Callable[[], Awaitable[blob.PutResult]]) -> blob.PutResult:
    for delay in (2, 4, 8):
        try:
            return await upload()
        except blob.BlobError as error:
            status = error.status_code
            # The SDK wraps connection failures in BlobUnknownError without an HTTP status.
            if not (
                (status is None and isinstance(error, blob.BlobUnknownError))
                or status in (408, 429)
                or 500 <= (status or 0) < 600
            ):
                raise
            if isinstance(error, blob.BlobServiceRateLimited):
                if error.retry_after > 60:
                    raise
                delay = max(delay, error.retry_after)
            reason = f"HTTP {status}" if status else type(error.__cause__ or error).__name__
            print(f"Vercel Blob upload of {pathname!r} failed ({reason}); retrying in {delay}s", flush=True)
            await asyncio.sleep(delay)
    return await upload()


async def upload_bytes(
    pathname: str, data: bytes, content_type: str, *, cache_control_max_age: int | None = None,
) -> blob.PutResult:
    return await retry_upload(
        pathname,
        lambda: blob.put_blob(
            pathname, data, access="public", content_type=content_type,
            allow_overwrite=True, cache_control_max_age=cache_control_max_age,
        ),
    )


async def file_chunks(file: BinaryIO, length: int):
    while length:
        chunk = await asyncio.to_thread(file.read, min(length, CHUNK_SIZE))
        if not chunk:
            raise OSError("File ended before the upload was complete")
        length -= len(chunk)
        yield chunk


async def upload_file(pathname: str, path: Path, content_type: str) -> blob.PutResult:
    size = path.stat().st_size

    async def attempt() -> blob.PutResult:
        # Start from byte zero on retry. The previous request may have stored these same bytes.
        with path.open("rb") as file:
            if size < 100 * 1024 * 1024:
                return await blob.put_blob(
                    pathname,
                    file_chunks(file, size),
                    access="public",
                    content_length=size,
                    content_type=content_type,
                    allow_overwrite=True,
                )
            async with blob.multipart_upload_blob(
                pathname, access="public", content_type=content_type, allow_overwrite=True,
            ) as upload:
                for offset in range(0, size, PART_SIZE):
                    length = min(PART_SIZE, size - offset)
                    await upload.upload_part(file_chunks(file, length), content_length=length)
            return upload.result

    return await retry_upload(pathname, attempt)


async def download_telegram_media(
    tg: TelegramClient, message: Message, path: Path | None = None,
) -> str | bytes | None:
    label = f"track {message.id}" if path is not None else f"cover for track {message.id}"
    print(f"Downloading {label} from Telegram", flush=True)
    loop = asyncio.get_running_loop()

    def report_progress(received: int, total: int | None) -> None:
        nonlocal last_bytes, next_log
        if received == last_bytes:
            return
        now = loop.time()
        last_bytes = received
        deadline.reschedule(now + TELEGRAM_DOWNLOAD_IDLE_TIMEOUT)
        if now >= next_log:
            progress = f"{received:,} of {total:,} bytes" if total else f"{received:,} bytes"
            print(f"Downloading {label} from Telegram: {progress}", flush=True)
            next_log = now + TELEGRAM_PROGRESS_INTERVAL

    for attempt, delay in enumerate((5, 10, None), start=1):
        last_bytes = 0
        next_log = loop.time() + TELEGRAM_PROGRESS_INTERVAL
        deadline = asyncio.timeout(TELEGRAM_DOWNLOAD_IDLE_TIMEOUT)
        try:
            async with deadline:
                return await tg.download_media(
                    message,
                    file=str(path) if path is not None else bytes,
                    thumb=None if path is not None else -1,
                    progress_callback=report_progress,
                )
        except (TimeoutError, ConnectionError, EOFError, errors.ServerError, errors.TimedOutError) as error:
            detail = (
                f"no bytes received for {TELEGRAM_DOWNLOAD_IDLE_TIMEOUT}s"
                if deadline.expired() else type(error).__name__
            )
            if delay is None:
                raise RuntimeError(f"Telegram download of {label} failed after {attempt} attempts ({detail})") from error
            print(f"Telegram download of {label} failed ({detail}); retrying in {delay}s", flush=True)
            await asyncio.sleep(delay)


async def publish_track(
    tg: TelegramClient,
    message: Message,
    existing: dict[str, blob.ListBlob],
    prefix: str,
    workspace: Path,
) -> PublishedTrack:
    file = message.file
    ext = file.ext if re.fullmatch(r"\.[A-Za-z0-9]{1,12}", file.ext or "") else ".mp3"
    title = file.title or (Path(file.name).stem if file.name else f"Track {message.id}")
    artist = file.performer or ""
    filename = track_filename(title, artist, ext)
    base = f"{prefix}/tracks/{message.id}-{message.document.id}"
    audio_path = f"{base}/audio/{filename}"
    stored_audio = existing.get(audio_path)
    if stored_audio is None:
        local = workspace / f"{message.id}.audio"
        saved = await download_telegram_media(tg, message, local)
        if not saved or not local.is_file():
            raise RuntimeError(f"Could not download track {message.id} from Telegram")
        size = local.stat().st_size
        if not size or (file.size and size != file.size):
            raise RuntimeError(f"Incomplete Telegram download for track {message.id}")
        content_type = file.mime_type or mimetypes.guess_type(filename)[0] or "audio/mpeg"
        print(f"Uploading track {message.id} to Vercel Blob ({size:,} bytes)", flush=True)
        audio_url = (await upload_file(audio_path, local, content_type)).url
    else:
        size = stored_audio.size
        audio_url = stored_audio.url

    cover_url = None
    if message.document.thumbs:
        cover_path = f"{base}/cover.jpg"
        stored_cover = existing.get(cover_path)
        if stored_cover is not None:
            cover_url = stored_cover.url
        else:
            thumbnail = await download_telegram_media(tg, message)
            if isinstance(thumbnail, bytes) and thumbnail:
                cover = await upload_bytes(cover_path, thumbnail, "image/jpeg")
                cover_url = cover.url

    return PublishedTrack(
        id=message.id,
        title=title,
        artist=artist,
        ext=ext,
        size=size,
        duration=file.duration or 0,
        date=message.date.isoformat(),
        cover=cover_url is not None,
        cover_url=cover_url,
        audio_url=audio_url,
    )


async def publish_archive(
    tracks: dict[int, PublishedTrack],
    existing: dict[str, blob.ListBlob],
    prefix: str,
    channel: str,
    workspace: Path,
) -> str:
    ordered = sorted(tracks.values(), key=lambda track: track.id)
    version = hashlib.sha256(json.dumps([str(t.audio_url) for t in ordered]).encode()).hexdigest()
    pathname = f"{prefix}/archives/{version}/{channel}.zip"
    if pathname in existing:
        return existing[pathname].url

    print(f"Building ZIP for {len(ordered)} tracks", flush=True)
    names = set()
    path = workspace / "library.zip"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_STORED) as archive:
        for track in ordered:
            name = track_filename(track.title, track.artist, track.ext)
            while name.casefold() in names:
                name = f"{track.id}_{name}"
            names.add(name.casefold())
            local = workspace / f"{track.id}.audio"
            if local.exists():
                archive.write(local, name)
            else:
                async with blob.stream_blob(str(track.audio_url), access="public") as audio:
                    with archive.open(name, "w", force_zip64=True) as entry:
                        async for chunk in audio:
                            entry.write(chunk)
    print(f"Uploading library ZIP to Vercel Blob ({path.stat().st_size:,} bytes)", flush=True)
    return (await upload_file(pathname, path, "application/zip")).url


def media_paths(library: Library) -> set[str]:
    urls = [library.archive_url]
    for track in library.tracks.values():
        urls.append(track.audio_url)
        if track.cover_url is not None:
            urls.append(track.cover_url)
    return {unquote(urlsplit(str(url)).path.lstrip("/")) for url in urls}


async def sync_library(tg: TelegramClient, channel: str, workspace: Path):
    entity = await tg.get_entity(channel)
    if not isinstance(entity, Channel):
        raise TypeError("CHANNEL must be a public Telegram channel username")

    prefix = f"ttv-music/{channel}"
    index_path = f"{prefix}/index.json"
    existing = {item.pathname: item async for item in blob.query_blobs(prefix=f"{prefix}/")}
    previous = None
    index = existing.get(index_path)
    if index is not None:
        result = await blob.get_blob(index.url, access="public")
        previous = Library.model_validate_json(result.body)

    print(f"Checking Telegram channel @{channel} for music ({len(existing)} objects already in Blob)", flush=True)
    tracks = {}
    async for message in tg.iter_messages(entity, filter=InputMessagesFilterMusic):
        if message.file and message.document:
            tracks[message.id] = await publish_track(tg, message, existing, prefix, workspace)
    archive_url = await publish_archive(tracks, existing, prefix, channel, workspace)
    library = Library(
        channel=channel, channel_title=entity.title, tracks=tracks, archive_url=archive_url,
    )
    if index is not None and library == previous:
        url = index.url
        print(f"Library unchanged ({len(tracks)} tracks)")
    else:
        # Publish the index last so a failed sync leaves the working library available.
        result = await upload_bytes(
            index_path, library.model_dump_json().encode(), "application/json", cache_control_max_age=60,
        )
        url = result.url
        print(f"Published {len(tracks)} tracks")
    print(f"LIBRARY_URL={url}", flush=True)

    # Keep the previous snapshot readable while CDN and function caches refresh.
    if previous is not None and datetime.now(UTC) - index.uploaded_at >= timedelta(minutes=20):
        keep = media_paths(library) | media_paths(previous)
        obsolete = [
            path for path in existing
            if path.startswith((f"{prefix}/tracks/", f"{prefix}/archives/")) and path not in keep
        ]
        for offset in range(0, len(obsolete), 100):
            await blob.delete_blob(obsolete[offset:offset + 100])


async def main():
    keys = ("API_ID", "API_HASH", "TG_SESSION", "CHANNEL", "BLOB_READ_WRITE_TOKEN")
    env = {key: os.getenv(key, "").strip() for key in keys}
    missing = [key for key, value in env.items() if not value]
    if missing:
        raise SystemExit(f"Missing sync configuration: {', '.join(missing)}")
    channel = env["CHANNEL"].lstrip("@").lower()
    if not re.fullmatch(r"[a-z0-9_]+", channel):
        raise SystemExit("CHANNEL must be a public Telegram channel username")
    try:
        api_id = int(env["API_ID"])
    except ValueError:
        raise SystemExit("API_ID must be a number") from None

    tg = TelegramClient(
        StringSession(env["TG_SESSION"]), api_id, env["API_HASH"],
        receive_updates=False, raise_last_call_error=True,
    )
    try:
        print(f"Connecting to Telegram for @{channel}", flush=True)
        await tg.connect()
        if not await tg.is_user_authorized():
            raise SystemExit("TG_SESSION is invalid or expired; run login.py to create a new one")
        with TemporaryDirectory(prefix="ttv-music-") as workspace:
            async with session():
                await sync_library(tg, channel, Path(workspace))
    finally:
        await tg.disconnect()


if __name__ == "__main__":
    asyncio.run(main())
