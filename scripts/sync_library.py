import asyncio
import hashlib
import json
import mimetypes
import os
import re
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import BinaryIO
from urllib.parse import unquote, urlsplit

from telethon import TelegramClient
from telethon.sessions import StringSession
from telethon.tl.types import Channel, InputMessagesFilterMusic, Message
from vercel import blob
from vercel.api import session

from library import Library, PublishedTrack

PART_SIZE = 32 * 1024 * 1024
CHUNK_SIZE = 1024 * 1024


def track_filename(title: str, artist: str, ext: str) -> str:
    label = f"{artist} - {title}" if artist else title
    safe = re.sub(r'[\\/:*?"<>|\x00-\x1f\x7f]+', "_", label).strip(" .")
    # Leave room for the extension and the prefix used for duplicate zip entries.
    safe = safe.encode("utf-8")[:200].decode("utf-8", errors="ignore").rstrip(" .")
    return (safe or "track") + ext


async def file_chunks(file: BinaryIO, length: int):
    while length:
        chunk = await asyncio.to_thread(file.read, min(length, CHUNK_SIZE))
        if not chunk:
            raise OSError("File ended before the upload was complete")
        length -= len(chunk)
        yield chunk


async def upload_file(pathname: str, path: Path, content_type: str) -> blob.PutResult:
    size = path.stat().st_size
    with path.open("rb") as file:
        if size < 100 * 1024 * 1024:
            return await blob.put_blob(
                pathname,
                file_chunks(file, size),
                access="public",
                content_length=size,
                content_type=content_type,
            )
        async with blob.multipart_upload_blob(
            pathname, access="public", content_type=content_type,
        ) as upload:
            for offset in range(0, size, PART_SIZE):
                length = min(PART_SIZE, size - offset)
                await upload.upload_part(file_chunks(file, length), content_length=length)
        return upload.result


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
        saved = await tg.download_media(message, file=str(local))
        if not saved or not local.is_file():
            raise RuntimeError(f"Could not download track {message.id} from Telegram")
        size = local.stat().st_size
        if not size or (file.size and size != file.size):
            raise RuntimeError(f"Incomplete Telegram download for track {message.id}")
        content_type = file.mime_type or mimetypes.guess_type(filename)[0] or "audio/mpeg"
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
            thumbnail = await tg.download_media(message, file=bytes, thumb=-1)
            if thumbnail:
                cover = await blob.put_blob(
                    cover_path, thumbnail, access="public", content_type="image/jpeg",
                )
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
        result = await blob.put_blob(
            index_path, library.model_dump_json().encode(), access="public",
            content_type="application/json", allow_overwrite=True, cache_control_max_age=60,
        )
        url = result.url
        print(f"Published {len(tracks)} tracks")
    print(f"LIBRARY_URL={url}")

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
        StringSession(env["TG_SESSION"]), api_id, env["API_HASH"], receive_updates=False,
    )
    try:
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
