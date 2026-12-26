import asyncio
import hashlib
import io
import json
import mimetypes
import os
import re
import shutil
import zipfile
from base64 import b64encode
from contextlib import closing, nullcontext, redirect_stdout
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.parse import quote, unquote, urlsplit
from urllib.request import urlopen
from uuid import uuid4

import boto3
import psycopg
from boto3.s3.transfer import TransferConfig
from botocore.config import Config
from botocore.exceptions import ReadTimeoutError
from mutagen import File, MutagenError
from pydantic import AnyHttpUrl
from telethon import TelegramClient, errors
from telethon.sessions import StringSession
from telethon.tl.functions.messages import CheckChatInviteRequest
from telethon.tl.types import Channel, ChatInviteAlready, InputMessagesFilterMusic, Message

from cover_art import embedded_cover, read_embedded_cover, thumbnail_edge
from library import Library, PublishedTrack
from media_duration import duration_of, read_duration
from storage import S3_PREFIX, channel_prefix, legacy_prefix

PART_SIZE = 32 * 1024 * 1024
LIST_PAGE_SIZE = 100
MIN_LIST_PAGE_SIZE = 25
MEDIA_CACHE = "public, max-age=2592000, immutable"
COVER_VERSION = 2
TELEGRAM_DOWNLOAD_IDLE_TIMEOUT = 90
TELEGRAM_PROGRESS_INTERVAL = 15


class TelegramDownloadError(RuntimeError):
    pass


@dataclass(frozen=True)
class StoredObject:
    size: int
    last_modified: datetime


def add_delete_content_md5(request, **_):
    # ParsPack requires the legacy Content-MD5 header even when the SDK sends a checksum.
    digest = hashlib.md5(request.body, usedforsecurity=False).digest()
    request.headers["Content-MD5"] = b64encode(digest).decode("ascii")


class S3Bucket:
    def __init__(self, endpoint: str, name: str, region: str, access_key: str, secret_key: str, *, private=False):
        self.name = name
        self.cache_control = "private, no-store" if private else MEDIA_CACHE
        self.base_url = f"{endpoint}/{name}"
        self.client = boto3.client(
            "s3",
            endpoint_url=endpoint,
            region_name=region,
            aws_access_key_id=access_key,
            aws_secret_access_key=secret_key,
            config=Config(
                signature_version="s3v4",
                s3={"addressing_style": "path"},
                request_checksum_calculation="when_required",
                response_checksum_validation="when_required",
                retries={"mode": "standard", "total_max_attempts": 4},
                connect_timeout=10,
                read_timeout=60,
            ),
        )
        self.client.meta.events.register("before-sign.s3.DeleteObjects", add_delete_content_md5)
        self.transfer = TransferConfig(
            multipart_threshold=PART_SIZE, multipart_chunksize=PART_SIZE, max_concurrency=2,
        )

    def url(self, key: str) -> str:
        return f"{self.base_url}/{quote(key)}"

    def key(self, url: AnyHttpUrl) -> str:
        return unquote(url.path or "").removeprefix(f"/{self.name}/")

    def list_objects(self, prefix: str) -> dict[str, StoredObject]:
        params = {"Bucket": self.name, "Prefix": prefix, "MaxKeys": LIST_PAGE_SIZE}
        objects = {}
        while True:
            try:
                page = self.client.list_objects_v2(**params)
            except ReadTimeoutError:
                if params["MaxKeys"] <= MIN_LIST_PAGE_SIZE:
                    raise
                params["MaxKeys"] //= 2
                print(
                    f"S3 listing timed out for {prefix}; retrying with {params['MaxKeys']} objects per page",
                    flush=True,
                )
                continue

            objects.update(
                (obj["Key"], StoredObject(obj["Size"], obj["LastModified"]))
                for obj in page.get("Contents", [])
            )
            print(f"Listed {len(objects):,} S3 objects for {prefix}", flush=True)
            if not page["IsTruncated"]:
                return objects
            token = page.get("NextContinuationToken")
            if not token or token == params.get("ContinuationToken"):
                raise RuntimeError(f"S3 did not advance the listing for {prefix}")
            params["ContinuationToken"] = token

    def read_object(self, key: str):
        return self.client.get_object(Bucket=self.name, Key=key)["Body"]

    def read_range(self, key: str, offset: int, length: int) -> bytes:
        result = self.client.get_object(
            Bucket=self.name, Key=key, Range=f"bytes={offset}-{offset + length - 1}",
        )
        with closing(result["Body"]) as body:
            if not result.get("ContentRange", "").startswith(f"bytes {offset}-"):
                raise RuntimeError(f"S3 did not honor the range request for {key}")
            return body.read(length)

    def read_index(self, key: str) -> Library:
        with closing(self.read_object(key)) as body:
            return Library.model_validate_json(body.read())

    def upload_bytes(self, key: str, data: bytes, content_type: str, *, cache_control: str | None = None):
        return self.client.put_object(
            Bucket=self.name, Key=key, Body=data, ContentType=content_type,
            CacheControl=cache_control or self.cache_control,
        )

    def upload_file(self, key: str, path: Path, content_type: str, filename: str) -> None:
        # Content-Disposition is used for link downloads; audio elements can still stream the file.
        self.client.upload_file(
            str(path), self.name, key,
            ExtraArgs={
                "ContentType": content_type,
                "ContentDisposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
                "CacheControl": self.cache_control,
            },
            Config=self.transfer,
        )

    def check_public(self, index_key: str, has_index: bool) -> None:
        key = index_key
        probe = {}
        probe_body = b"tynx"
        if not has_index:
            key = f"{index_key}.check-{uuid4().hex}"
            result = self.upload_bytes(key, probe_body, "text/plain", cache_control="no-store")
            probe = {"Key": key}
            if "VersionId" in result:
                probe["VersionId"] = result["VersionId"]
        try:
            with urlopen(self.url(key), timeout=10) as response:
                if probe and response.read(len(probe_body) + 1) != probe_body:
                    raise RuntimeError("The public S3 URL did not return the uploaded object")
        except HTTPError as error:
            if error.code in (401, 403):
                raise RuntimeError("Set the dedicated music bucket to Public in ParsPack before syncing") from error
            raise
        finally:
            if probe:
                self.client.delete_object(Bucket=self.name, **probe)

    def check_private(self, prefix: str) -> None:
        key = f"{prefix}/.check-{uuid4().hex}"
        result = self.upload_bytes(key, b"tynx", "text/plain")
        version = {"VersionId": result["VersionId"]} if "VersionId" in result else {}
        try:
            with urlopen(self.url(key), timeout=10):
                raise RuntimeError("Managed channels require a private S3 bucket")
        except HTTPError as error:
            if error.code not in (401, 403, 404):
                raise
        finally:
            self.client.delete_object(Bucket=self.name, Key=key, **version)

    def delete_objects(self, keys: list[str]) -> None:
        for offset in range(0, len(keys), 100):
            response = self.client.delete_objects(
                Bucket=self.name,
                Delete={"Objects": [{"Key": key} for key in keys[offset:offset + 100]]},
            )
            if failures := response.get("Errors"):
                first = failures[0]
                raise RuntimeError(f"Could not delete S3 object {first['Key']!r}: {first['Code']}")


def track_filename(title: str, artist: str, ext: str) -> str:
    label = f"{artist} - {title}" if artist else title
    safe = re.sub(r'[\\/:*?"<>|\x00-\x1f\x7f]+', "_", label).strip(" .")
    # Leave room for the extension and the prefix used for duplicate zip entries.
    safe = safe.encode("utf-8")[:200].decode("utf-8", errors="ignore").rstrip(" .")
    return (safe or "track") + ext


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
                raise TelegramDownloadError(
                    f"Telegram download of {label} failed after {attempt} attempts ({detail})"
                ) from error
            print(f"Telegram download of {label} failed ({detail}); retrying in {delay}s", flush=True)
            await asyncio.sleep(delay)


def track_metadata(message: Message, prefix: str) -> tuple[PublishedTrack, str]:
    file = message.file
    ext = file.ext if re.fullmatch(r"\.[A-Za-z0-9]{1,12}", file.ext or "") else ".mp3"
    title = file.title or (Path(file.name).stem if file.name else f"Track {message.id}")
    return PublishedTrack(
        id=message.id, title=title, artist=file.performer or "", ext=ext, size=file.size or 0,
        duration=file.duration or 0, date=message.date.isoformat(), cover=False,
    ), f"{prefix}/tracks/{message.id}-{message.document.id}"


def music_tags(source, **options) -> tuple[str, int | None]:
    """Read embedded tags. The Telegram message date is unrelated to the release."""
    try:
        audio = File(source, easy=True, **options)
        tags = audio.tags if audio is not None and audio.tags else {}
        genre = "; ".join(str(value).strip() for value in tags.get("genre", []))[:160]
        for field in ("originaldate", "releasedate", "date", "year"):
            for value in tags.get(field, []):
                match = re.match(r"^(19\d{2}|20\d{2})(?:$|[-/ .])", str(value).strip())
                if match and int(match[1]) <= datetime.now(UTC).year:
                    return genre, int(match[1])
        return genre, None
    except (MutagenError, ValueError, EOFError):
        return "", None


def stored_music_tags(storage: S3Bucket, key: str, size: int) -> tuple[str, int | None]:
    with io.BufferedReader(StoredAudio(storage, key, size), buffer_size=64 * 1024) as source:
        return music_tags(source, filename=key)


async def publish_track(
    tg: TelegramClient,
    message: Message,
    storage: S3Bucket,
    existing: dict[str, StoredObject],
    prefix: str,
    workspace: Path,
    previous: PublishedTrack | None,
) -> PublishedTrack:
    file = message.file
    track, base = track_metadata(message, prefix)
    filename = track_filename(track.title, track.artist, track.ext)
    audio_path = f"{base}/audio/{filename}"
    audio_url = storage.url(audio_path)
    duration = file.duration or 0
    if not duration and previous and str(previous.audio_url) == audio_url:
        duration = previous.duration
    stored_audio = existing.get(audio_path)
    thumbs = message.document.thumbs
    embedded_path = f"{base}/cover-v{COVER_VERSION}.jpg"
    cover_url = storage.url(embedded_path) if embedded_path in existing else None
    has_cover_result = cover_url is not None
    if (
        not has_cover_result
        and previous
        and previous.cover_version == COVER_VERSION
        and str(previous.audio_url) == audio_url
    ):
        if previous.cover_url and storage.key(previous.cover_url) in existing:
            cover_url = str(previous.cover_url)
            has_cover_result = True
        elif previous.cover_url is None and not thumbs:
            has_cover_result = True

    minimum_cover_edge = thumbnail_edge(thumbs)
    embedded = None
    if stored_audio is None:
        local = workspace / f"{message.id}.audio"
        saved = await download_telegram_media(tg, message, local)
        if not saved or not local.is_file():
            raise RuntimeError(f"Could not download track {message.id} from Telegram")
        size = local.stat().st_size
        if not size or (file.size and size != file.size):
            raise RuntimeError(f"Incomplete Telegram download for track {message.id}")
        track.genre, track.release_year = await asyncio.to_thread(music_tags, local)
        if not duration:
            duration = await asyncio.to_thread(read_duration, local)
        if not has_cover_result:
            embedded = await asyncio.to_thread(read_embedded_cover, local, minimum_cover_edge)
        content_type = file.mime_type or mimetypes.guess_type(filename)[0] or "audio/mpeg"
        print(f"Uploading track {message.id} to S3 ({size:,} bytes)", flush=True)
        await asyncio.to_thread(storage.upload_file, audio_path, local, content_type, filename)
    else:
        size = stored_audio.size
        if previous and str(previous.audio_url) == audio_url:
            track.genre, track.release_year = previous.genre, previous.release_year
        if not duration or not has_cover_result:
            duration, embedded = await asyncio.to_thread(
                inspect_stored_audio, storage, audio_path, size, duration,
                None if has_cover_result else minimum_cover_edge,
            )

    if embedded:
        await asyncio.to_thread(storage.upload_bytes, embedded_path, embedded, "image/jpeg")
        cover_url = storage.url(embedded_path)
    elif not has_cover_result and thumbs:
        thumbnail_path = f"{base}/cover.jpg"
        if thumbnail_path in existing:
            cover_url = storage.url(thumbnail_path)
        else:
            try:
                thumbnail = await download_telegram_media(tg, message)
            except TelegramDownloadError as error:
                print(f"{error}. Will retry the cover on the next sync.", flush=True)
                thumbnail = None
            if isinstance(thumbnail, bytes) and thumbnail:
                await asyncio.to_thread(storage.upload_bytes, thumbnail_path, thumbnail, "image/jpeg")
                cover_url = storage.url(thumbnail_path)

    return track.model_copy(update={
        "size": size, "duration": duration, "cover": cover_url is not None, "cover_version": COVER_VERSION,
        "cover_url": AnyHttpUrl(cover_url) if cover_url else None, "audio_url": AnyHttpUrl(audio_url),
    })


class StoredAudio(io.RawIOBase):
    def __init__(self, storage: S3Bucket, key: str, size: int):
        self.storage = storage
        self.key = key
        self.size = size
        self.position = 0

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.position

    def seek(self, offset, whence=io.SEEK_SET):
        if whence not in (io.SEEK_SET, io.SEEK_CUR, io.SEEK_END):
            raise ValueError("invalid seek origin")
        position = (0, self.position, self.size)[whence] + offset
        if position < 0:
            raise OSError("negative seek position")
        self.position = position
        return position

    def readinto(self, buffer):
        length = min(len(buffer), self.size - self.position)
        if length <= 0:
            return 0
        data = self.storage.read_range(self.key, self.position, length)
        if len(data) != length:
            raise EOFError(f"Incomplete S3 range for {self.key}")
        buffer[:length] = data
        self.position += length
        return length


def inspect_stored_audio(
    storage: S3Bucket, key: str, size: int, duration: float, minimum_cover_edge: int | None,
) -> tuple[float, bytes | None]:
    # Metadata tags can be near either end of the file. Read only the blocks Mutagen needs.
    with io.BufferedReader(StoredAudio(storage, key, size), buffer_size=64 * 1024) as source:
        try:
            audio = File(source, filename=key)
        except (MutagenError, OSError):
            return duration, None
        cover = embedded_cover(audio, minimum_cover_edge) if minimum_cover_edge is not None else None
        return duration or duration_of(audio), cover


def publish_archive(
    storage: S3Bucket,
    tracks: dict[int, PublishedTrack],
    existing: dict[str, StoredObject],
    prefix: str,
    channel: str,
    workspace: Path,
) -> str:
    ordered = sorted(tracks.values(), key=lambda track: track.id)
    version = hashlib.sha256(json.dumps([str(t.audio_url) for t in ordered]).encode()).hexdigest()
    filename = f"{channel}.zip"
    key = f"{prefix}/archives/{version}/{filename}"
    if key in existing:
        return storage.url(key)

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
                with (
                    closing(storage.read_object(storage.key(track.audio_url))) as audio,
                    archive.open(name, "w", force_zip64=True) as entry,
                ):
                    shutil.copyfileobj(audio, entry, length=1024 * 1024)
    print(f"Uploading library ZIP to S3 ({path.stat().st_size:,} bytes)", flush=True)
    storage.upload_file(key, path, "application/zip", filename)
    return storage.url(key)


def media_keys(storage: S3Bucket, library: Library) -> set[str]:
    urls = [library.archive_url] if library.archive_url else []
    for track in library.tracks.values():
        if track.audio_url is not None:
            urls.append(track.audio_url)
        if track.cover_url is not None:
            urls.append(track.cover_url)
    return {storage.key(url) for url in urls}


async def sync_library(tg: TelegramClient, storage: S3Bucket, channel: str, workspace: Path, *,
                       featured: bool, generation=None, entity=None):
    if entity is None:
        entity = await tg.get_entity(channel)
    if not isinstance(entity, Channel):
        raise TypeError("CHANNELS must contain public Telegram channel usernames")

    prefix = channel_prefix(channel, generation) if generation else legacy_prefix(channel)
    index_key = f"{prefix}/index.json"
    print(f"Listing stored objects for @{channel}", flush=True)
    existing = await asyncio.to_thread(storage.list_objects, f"{prefix}/")
    index = existing.get(index_key)
    if not generation:
        await asyncio.to_thread(storage.check_public, index_key, index is not None)
    previous = await asyncio.to_thread(storage.read_index, index_key) if index is not None else None

    print(f"Checking Telegram channel @{channel} for music ({len(existing)} objects already in S3)", flush=True)
    tracks = {}
    failed = 0
    async for message in tg.iter_messages(entity, filter=InputMessagesFilterMusic):
        if message.file and message.document:
            try:
                tracks[message.id] = await publish_track(
                    tg, message, storage, existing, prefix, workspace,
                    previous.tracks.get(message.id) if previous else None,
                )
            except TelegramDownloadError:
                failed += 1
    if failed:
        raise RuntimeError(f"Telegram audio download failed for {failed} track(s)")
    photo_url = previous.photo_url if previous else None
    try:
        photo = await tg.download_profile_photo(entity, file=bytes)
        if photo:
            digest = hashlib.sha256(photo).hexdigest()[:16]
            photo_key = f"{prefix}/avatar/{digest}.jpg"
            if photo_key not in existing:
                await asyncio.to_thread(storage.upload_bytes, photo_key, photo, "image/jpeg")
            photo_url = storage.url(photo_key)
            stale = [key for key in existing if key.startswith(f"{prefix}/avatar/") and key != photo_key]
            if stale:
                await asyncio.to_thread(storage.delete_objects, stale)
    except Exception as error:
        print(f"Could not update the channel photo: {type(error).__name__}", flush=True)
    archive_url = None
    if featured:
        archive_url = await asyncio.to_thread(publish_archive, storage, tracks, existing, prefix, channel, workspace)
    library = Library(
        channel=channel, channel_title=entity.title, tracks=tracks, archive_url=archive_url, photo_url=photo_url,
    )
    if library == previous:
        print(f"Library unchanged ({len(tracks)} tracks)")
    else:
        # Publish the index last so a failed sync leaves the working library available.
        await asyncio.to_thread(
            storage.upload_bytes,
            index_key, library.model_dump_json().encode(), "application/json",
            cache_control="private, no-store" if generation else "public, max-age=60",
        )
        print(f"Published {len(tracks)} tracks")
    print(f"LIBRARY_URL={storage.url(index_key)}", flush=True)

    if not featured:
        await asyncio.to_thread(storage.delete_objects, [key for key in existing if key.startswith(f"{prefix}/archives/")])

    # Keep the previous snapshot readable while CDN and function caches refresh.
    if index is not None and previous is not None and datetime.now(UTC) - index.last_modified >= timedelta(minutes=20):
        keep = media_keys(storage, library) | media_keys(storage, previous)
        obsolete = [
            key for key in existing
            if (key.startswith(f"{prefix}/tracks/") or (featured and key.startswith(f"{prefix}/archives/")))
            and key not in keep
        ]
        await asyncio.to_thread(storage.delete_objects, obsolete)


class PrivateChannelMembershipRequired(Exception):
    pass


async def private_invite_entity(tg, invite):
    result = await tg(CheckChatInviteRequest(invite))
    if not isinstance(result, ChatInviteAlready) or not isinstance(result.chat, Channel) or not result.chat.broadcast:
        raise PrivateChannelMembershipRequired
    return result.chat


async def resolve_private_invite(tg, db, channel, generation, invite):
    entity = await private_invite_entity(tg, invite)
    # Keep the Telegram ID after validation so the invite can expire or be revoked.
    cursor = await db.execute("""
        update music.channels
        set telegram_channel_id = %s, telegram_invite = null, title = coalesce(nullif(title, ''), %s)
        where id = %s and generation = %s and status = 'approved' and telegram_invite = %s
        """, (entity.id, entity.title[:100], channel, generation, invite))
    return entity if cursor.rowcount else None


async def sync_channels(tg, storage, channels, *, db=None):
    if not channels:
        return []
    print("Connecting to Telegram", flush=True)
    await tg.connect()
    if not await tg.is_user_authorized():
        raise SystemExit("TG_SESSION is invalid or expired; run login.py to create a new one")
    failed = []
    managed = db is not None
    member_channels = None
    # Managed channels may be private even though the Action logs are public.
    with open(os.devnull, "w") if managed else nullcontext() as quiet:
        for index, (channel, featured, generation, invite, peer_id) in enumerate(channels, 1):
            label = f"channel {index} of {len(channels)}" if managed else f"@{channel}"
            if managed:
                print(f"Syncing {label}", flush=True)
            try:
                output = redirect_stdout(quiet) if managed else nullcontext()
                with TemporaryDirectory(prefix="tynx-") as workspace, output:
                    entity = None
                    if invite:
                        entity = await resolve_private_invite(tg, db, channel, generation, invite)
                        if entity is None:
                            continue
                    elif peer_id:
                        if member_channels is None:
                            member_channels = {dialog.entity.id: dialog.entity async for dialog in tg.iter_dialogs()
                                               if isinstance(dialog.entity, Channel) and dialog.entity.broadcast}
                        entity = member_channels.get(peer_id)
                        if entity is None:
                            raise PrivateChannelMembershipRequired
                    await sync_library(tg, storage, channel, Path(workspace),
                                       featured=featured, generation=generation, entity=entity)
            except Exception as error:
                failed.append(channel)
                print(f"Sync failed for {label}: {type(error).__name__ if managed else str(error)}", flush=True)
    return failed


async def purge_deleted_media(db, storage):
    failed = []
    deleted = await (await db.execute("select channel_id, generation from music.media_deletions")).fetchall()
    for channel, generation in deleted:
        try:
            objects = await asyncio.to_thread(storage.list_objects, channel_prefix(channel, generation) + "/")
            await asyncio.to_thread(storage.delete_objects, list(objects))
            await db.execute("delete from music.media_deletions where generation = %s", (generation,))
        except Exception as error:
            failed.append(channel)
            print(f"Storage cleanup failed: {type(error).__name__}", flush=True)
    return failed


async def sync_managed(tg, storage, dsn):
    async with await psycopg.AsyncConnection.connect(dsn, autocommit=True, prepare_threshold=None) as db:
        locked = await (await db.execute("select pg_try_advisory_lock(672934609)")).fetchone()
        if not locked[0]:
            raise SystemExit("Another managed sync is running.")
        try:
            await asyncio.to_thread(storage.check_private, S3_PREFIX)
            await purge_deleted_media(db, storage)
            await db.execute("delete from music.auth_limits where expires_at <= now()")
            await db.execute("delete from music.sessions where expires_at <= now()")
            await db.execute("delete from music.email_links where expires_at <= now()")
            channels = await (await db.execute("""
                select id, tier = 'featured', generation, telegram_invite, telegram_channel_id
                from music.channels where status = 'approved' order by id
                """)).fetchall()
            try:
                failed = await sync_channels(tg, storage, channels, db=db)
            finally:
                cleanup_failed = await purge_deleted_media(db, storage)
            return sorted(set(failed + cleanup_failed))
        finally:
            await db.execute("select pg_advisory_unlock(672934609)")


async def main():
    keys = (
        "API_ID", "API_HASH", "TG_SESSION",
        "S3_ENDPOINT_URL", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY",
    )
    env = {key: os.getenv(key, "").strip() for key in keys}
    missing = [key for key, value in env.items() if not value]
    if missing:
        raise SystemExit(f"Missing sync configuration: {', '.join(missing)}")
    managed = os.getenv("SUPABASE_SYNC_DB_URL", "").strip()
    channels = tuple(dict.fromkeys(
        part.strip().lstrip("@").lower()
        for part in (os.getenv("CHANNELS") or os.getenv("CHANNEL", "")).split(",") if part.strip()
    ))
    if not managed and (not channels or any(not re.fullmatch(r"[a-z0-9_]+", channel) for channel in channels)):
        raise SystemExit("CHANNELS must contain public Telegram channel usernames")
    featured = {part.strip().lstrip("@").lower() for part in os.getenv("FEATURED_CHANNELS", "").split(",")}
    try:
        api_id = int(env["API_ID"])
    except ValueError:
        raise SystemExit("API_ID must be a number") from None

    endpoint = env["S3_ENDPOINT_URL"].rstrip("/")
    if "://" not in endpoint:
        endpoint = f"https://{endpoint}"
    parts = urlsplit(endpoint)
    if (
        parts.scheme != "https" or not parts.hostname or parts.username is not None
        or parts.path or parts.query or parts.fragment
    ):
        raise SystemExit("S3_ENDPOINT_URL must be an HTTPS S3 endpoint, such as https://c123456.parspack.net")

    tg = TelegramClient(
        StringSession(env["TG_SESSION"]), api_id, env["API_HASH"],
        receive_updates=False, raise_last_call_error=True,
    )
    storage = S3Bucket(
        endpoint, env["S3_BUCKET"], os.getenv("S3_REGION", "").strip() or "ir",
        env["S3_ACCESS_KEY_ID"], env["S3_SECRET_ACCESS_KEY"], private=bool(managed),
    )
    try:
        failed = (await sync_managed(tg, storage, managed) if managed else
                  await sync_channels(tg, storage, [(channel, channel in featured, None, None, None) for channel in channels]))
        if failed:
            raise SystemExit(f"Could not sync or remove {len(failed)} channel(s)." if managed else f"Could not sync: {', '.join(failed)}")
    finally:
        storage.client.close()
        await tg.disconnect()


if __name__ == "__main__":
    asyncio.run(main())
