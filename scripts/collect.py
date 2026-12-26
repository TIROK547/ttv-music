"""Resumable metadata scans and sequential audio uploads for managed channels."""
import asyncio
import logging
import os
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

import httpx
import psycopg
from botocore.exceptions import ClientError
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import AnyHttpUrl
from telethon import TelegramClient
from telethon.sessions import StringSession
from telethon.tl.types import Channel, InputMessagesFilterMusic, PeerChannel

from accounts import one, rows
from library import PublishedTrack
from lyrics import CLIENT
from scripts.catalog_match import store_cover, store_metadata
from scripts.official_metadata import find_recording, front_cover, recording_links
from scripts.sync_library import (
    PrivateChannelMembershipRequired, S3Bucket, download_telegram_media, private_invite_entity,
    publish_archive, publish_track, resolve_private_invite, stored_music_tags, track_metadata,
)
from storage import S3_PREFIX, channel_prefix

logger = logging.getLogger(__name__)
# HTTPX logs full search URLs at INFO, including titles from private channels.
logging.getLogger("httpx").setLevel(logging.WARNING)
SCAN_PAGE = 20
LOCK = 672934609  # Also used by the legacy managed importer during cutover.
CHANNEL_FIELDS = "c.id, c.generation, c.tier, c.telegram_invite, c.telegram_channel_id"
MISSING_OBJECT = {"404", "NoSuchKey", "NotFound"}
CHECK_PAGE = 300


@contextmanager
def collector_bucket():
    bucket = S3Bucket(
        os.environ["S3_ENDPOINT_URL"].rstrip("/"), os.environ["S3_BUCKET"],
        os.getenv("S3_REGION") or "ir", os.environ["S3_ACCESS_KEY_ID"], os.environ["S3_SECRET_ACCESS_KEY"],
        private=True,
    )
    try:
        yield bucket
    finally:
        bucket.client.close()


async def telegram_entity(tg, db, channel, cache, *, inspect_only=False):
    name = channel["id"]
    if name not in cache:
        if channel["telegram_invite"]:
            invite = channel["telegram_invite"]
            entity = (await private_invite_entity(tg, invite) if inspect_only
                      else await resolve_private_invite(tg, db, name, channel["generation"], invite))
        elif channel["telegram_channel_id"]:
            peer_id = channel["telegram_channel_id"]
            try:
                entity = await tg.get_entity(PeerChannel(peer_id))
            except ValueError:
                entity = None
                async for dialog in tg.iter_dialogs():
                    if isinstance(dialog.entity, Channel) and dialog.entity.id == peer_id:
                        entity = dialog.entity
                        break
        else:
            entity = await tg.get_entity(name)
        if not isinstance(entity, Channel) or not entity.broadcast:
            raise ValueError("Telegram channel is unavailable")
        cache[name] = entity
    return cache[name]


async def check_channel_data(tg, db, check):
    try:
        async with asyncio.timeout(18):
            entity = await telegram_entity(tg, db, check, {}, inspect_only=True)
            offset = check["offset_id"]
            posts = tracks = seconds = size = missing = 0
            async for message in tg.iter_messages(
                entity, filter=InputMessagesFilterMusic, offset_id=offset, limit=CHECK_PAGE,
            ):
                offset = message.id
                posts += 1
                if message.file and message.document:
                    tracks += 1
                    seconds += message.file.duration or 0
                    size += message.file.size or 0
                    missing += not message.file.duration
    except Exception as error:
        logger.warning("Telegram data check failed (%s)", type(error).__name__)
        message = ("The Telegram sync account must be a member of this channel."
                   if isinstance(error, PrivateChannelMembershipRequired)
                   else "Could not read the Telegram channel. Check its link and sync account, then retry.")
        await db.execute("""
            update music.channel_checks set status = 'failed', source_invite = null, error = %s, updated_at = now()
            where job_id = %s
            """, (message, check["job_id"]))
        return
    more = posts == CHECK_PAGE
    await db.execute("""
        update music.channel_checks set status = %s, offset_id = %s, tracks = tracks + %s,
            seconds = seconds + %s, bytes = bytes + %s, missing_duration = missing_duration + %s, updated_at = now(),
            source_invite = case when %s then source_invite end
        where job_id = %s
        """, ("queued" if more else "complete", offset, tracks, seconds, size, missing, more, check["job_id"]))


async def seed_import(db, storage, channel, prefix):
    try:
        library = await asyncio.to_thread(storage.read_index, f"{prefix}/index.json")
    except ClientError as error:
        if error.response["Error"]["Code"] not in MISSING_OBJECT:
            raise
        library = None
    if library and library.channel != channel["id"]:
        raise ValueError("Stored index does not match the channel")
    generation = channel["generation"]
    async with db.transaction():
        if not await one(db, """
            select id from music.channels where generation = %s and status = 'approved' for share
            """, (generation,)):
            return
        await db.execute("""
            insert into music.imports (generation, title, photo_url, archive_url)
            values (%s, %s, %s, %s)
            """, (generation, library.channel_title if library else "",
                  str(library.photo_url) if library and library.photo_url else None,
                  str(library.archive_url) if library and library.archive_url else None))
        if library and library.tracks:
            async with db.cursor() as cursor:
                await cursor.executemany("""
                    insert into music.import_tracks (generation, id, data) values (%s, %s, %s)
                    """, [(generation, track.id, Jsonb(track.model_dump(mode="json"))) for track in library.tracks.values()])


async def discover_page(tg, db, storage, channel, entity, prefix, deadline):
    generation = channel["generation"]
    state = await one(db, "select * from music.imports where generation = %s", (generation,))
    if state is None:
        return

    # Start a new snapshot at the newest message, then resume older pages by message ID.
    cycle = state["scan_started"] or (await one(db, "select now() as ts"))["ts"]
    messages = [message async for message in tg.iter_messages(
        entity, filter=InputMessagesFilterMusic, offset_id=state["scan_before"], limit=SCAN_PAGE,
    )]
    photo_id, photo_url = state["photo_id"], state["photo_url"]
    if not state["scan_before"]:
        current_photo = getattr(entity.photo, "photo_id", None)
        if photo_id != current_photo or (current_photo is None and photo_url):
            try:
                photo = await tg.download_profile_photo(entity, file=bytes) if current_photo else None
                if photo:
                    key = f"{prefix}/avatar/{current_photo}.jpg"
                    await asyncio.to_thread(storage.upload_bytes, key, photo, "image/jpeg")
                    photo_id, photo_url = current_photo, storage.url(key)
                elif current_photo is None:
                    photo_id = photo_url = None
            except Exception as error:
                logger.warning("Telegram avatar import failed (%s)", type(error).__name__)

    ids = [message.id for message in messages]
    previous = {row["id"]: row for row in await rows(db, """
        select id, document_id, data from music.import_tracks where generation = %s and id = any(%s)
        """, (generation, ids))}
    # When a recent complete scan already saw the entire newest page, skip
    # the remaining history. A partial look must never prune older tracks.
    if (not state["scan_started"] and len(messages) == SCAN_PAGE
            and all(m.document and m.id in previous and previous[m.id]["document_id"] == m.document.id
                    for m in messages)
            and not await one(db, """
                select 1 from music.import_tracks where generation = %s
                and (seen_at is null or seen_at < now() - interval '24 hours') limit 1
                """, (generation,))):
        await db.execute("""
            update music.imports set title = %s, photo_id = %s, photo_url = %s,
                scan_at = now() + interval '30 minutes' where generation = %s
            """, (entity.title, photo_id, photo_url, generation))
        return

    replaced = []
    cursor = 0
    processed = 0
    for message in messages:
        if processed and asyncio.get_running_loop().time() >= deadline:
            break
        cursor = message.id
        processed += 1
        if not message.file or not message.document:
            continue
        track, base = track_metadata(message, prefix)
        prior = previous.get(message.id)
        if prior and (prior["document_id"] == message.document.id or (
            prior["document_id"] is None and (prior["data"].get("audio_url") or "").startswith(storage.url(base) + "/")
        )):
            saved = PublishedTrack.model_validate(prior["data"])
            track.audio_url = saved.audio_url
            track.cover_url, track.cover_version = saved.cover_url, saved.cover_version
            track.cover = saved.cover
            track.duration = track.duration or saved.duration
            track.genre, track.release_year = saved.genre, saved.release_year
            if (track.title, track.artist) == (saved.title, saved.artist):
                track.metadata_version = saved.metadata_version
                track.official, track.metadata_retry_at = saved.official, saved.metadata_retry_at
            elif saved.official:
                replaced.append(saved.official.model_dump(mode="json"))
        elif prior:
            replaced.append(prior["data"])
        if not track.cover and message.document.thumbs:
            try:
                async with asyncio.timeout(5):
                    image = await download_telegram_media(tg, message)
                    if isinstance(image, bytes) and image:
                        key = f"{base}/cover.jpg"
                        await asyncio.to_thread(storage.upload_bytes, key, image, "image/jpeg")
                        track.cover_url, track.cover = AnyHttpUrl(storage.url(key)), True
            except Exception as error:
                logger.warning("Track thumbnail import failed (%s)", type(error).__name__)

        async with db.transaction():
            saved = await one(db, """
                insert into music.import_tracks as existing (generation, id, document_id, data, seen_at)
                select generation, %s, %s, %s, %s from music.imports where generation = %s
                on conflict (generation, id) do update set document_id = excluded.document_id,
                    data = excluded.data, seen_at = excluded.seen_at,
                    attempts = case when existing.document_id = excluded.document_id then existing.attempts else 0 end,
                    retry_at = case when existing.document_id = excluded.document_id then existing.retry_at else now() end
                returning id
                """, (message.id, message.document.id, Jsonb(track.model_dump(mode="json")), cycle, generation))
            if saved and not prior:
                await db.execute("""
                    insert into music.notifications (user_id, channel_id, generation, track_id, title)
                    select f.user_id, c.id, c.generation, %s, %s
                    from music.follows f join music.channels c on c.id = f.channel_id
                    where c.generation = %s and c.status = 'approved' and f.notify_since <= %s
                        and (c.visibility = 'public' or f.user_id = c.owner_id or f.invited)
                    on conflict do nothing
                    """, (message.id, track.title, generation, message.date))

    async with db.transaction():
        more = processed < len(messages) or len(messages) == SCAN_PAGE
        await db.execute("""
            update music.imports set title = %s, photo_id = %s, photo_url = %s,
                scan_before = %s, scan_started = %s,
                scan_at = now() + case when %s then interval '0' else interval '30 minutes' end
            where generation = %s
            """, (entity.title, photo_id, photo_url, cursor if more else 0, cycle if more else None, more, generation))
        if not more:
            deleted = await rows(db, """
                delete from music.import_tracks where generation = %s and seen_at is distinct from %s returning data
                """, (generation, cycle))
            replaced.extend(row["data"] for row in deleted)

    retired_keys = {
        storage.key(AnyHttpUrl(url)) for track in replaced
        for url in (track.get("audio_url"), track.get("cover_url"), (track.get("official") or {}).get("cover_url"))
        if url and url.startswith(storage.url(prefix + "/tracks/"))
    }
    if retired_keys:
        await asyncio.to_thread(storage.delete_objects, sorted(retired_keys))


async def next_audio(tg, db, storage, cache, *, priority_only=False):
    job = await one(db, f"""
        with next as (
            select t.generation, t.id
            from music.import_tracks t join music.channels c using (generation)
            where c.status = 'approved' and t.data->>'audio_url' is null and t.retry_at <= now()
            and (not %s or t.requested_at is not null)
            order by t.requested_at desc nulls last, t.id desc, t.generation limit 1
            for update of t skip locked
        )
        update music.import_tracks t set attempts = least(t.attempts + 1, 8),
            retry_at = now() + least(1800, 120 * (1 << t.attempts)) * interval '1 second'
        from next, music.channels c
        where t.generation = next.generation and t.id = next.id and c.generation = t.generation
        returning {CHANNEL_FIELDS}, t.id as track_id, t.document_id, t.data
        """, (priority_only,))
    if not job:
        return False
    try:
        entity = await telegram_entity(tg, db, job, cache)
        message = await tg.get_messages(entity, ids=job["track_id"])
        if message is None or not message.document or message.document.id != job["document_id"]:
            # Reconcile a removed or replaced post on the next scan.
            await db.execute("update music.imports set scan_at = now() where generation = %s", (job["generation"],))
            return True

        prefix = channel_prefix(job["id"], job["generation"])
        _, base = track_metadata(message, prefix)
        existing = await asyncio.to_thread(storage.list_objects, f"{base}/")
        with TemporaryDirectory(prefix="tynx-track-") as directory:
            track = await publish_track(tg, message, storage, existing, prefix, Path(directory),
                                        PublishedTrack.model_validate(job["data"]))
        await db.execute("""
            update music.import_tracks set data = %s, attempts = 0, requested_at = null, retry_at = now()
            where generation = %s and id = %s and document_id = %s
            """, (Jsonb(track.model_dump(mode="json")), job["generation"], job["track_id"], job["document_id"]))
    except Exception as error:
        logger.warning("Telegram audio import failed (%s)", type(error).__name__)
    return True


async def index_public_track(db, storage):
    # Older imports lack tags. Inspect one stored file per spare tick, without
    # downloading the whole library or holding a transaction during S3 reads.
    row = await one(db, """
        select c.id as channel, t.generation, t.id, t.data from music.import_tracks t
        join music.channels c using (generation)
        where c.status = 'approved' and c.visibility = 'public'
          and t.data->>'audio_url' is not null and t.data->>'genre' is null
        order by random() limit 1
        """)
    if not row:
        return
    track = PublishedTrack.model_validate(row["data"])
    prefix = channel_prefix(row["channel"], row["generation"]) + "/tracks/"
    if not str(track.audio_url).startswith(storage.url(prefix)):
        return
    key = storage.key(track.audio_url)
    genre, year = await asyncio.to_thread(stored_music_tags, storage, key, track.size)
    await db.execute("""
        update music.import_tracks set data = data || %s
        where generation = %s and id = %s and data->>'audio_url' = %s
        """, (Jsonb({"genre": genre, "release_year": year}), row["generation"], row["id"], str(track.audio_url)))


async def enrich_tracks(db, storage):
    # collect_once holds the advisory lock. Pace searches across this batch and
    # keep external requests out of both database transactions and playback.
    pending = await rows(db, """
        select c.id as channel, c.visibility, t.generation, t.id, t.document_id, t.data
        from music.import_tracks t join music.channels c using (generation)
        where c.status = 'approved' and t.data->>'audio_url' is not null
          and (
            (c.visibility = 'public' and coalesce(t.data->>'metadata_version', '0') = '0')
            or (coalesce((t.data->>'metadata_retry_at')::timestamptz, '-infinity') <= now()
                and (c.visibility = 'public' or t.data->'official'->>'cover_url' is null
                     or t.data->'official'->>'platform_links' is null))
          )
        order by (t.data->>'metadata_retry_at' is null) desc,
                 coalesce(t.data->>'metadata_version', '0'), (t.data->>'cover_url' is null) desc,
                 t.data->>'date' desc, t.id desc
        limit 4
        """)
    if not pending:
        return
    loop = asyncio.get_running_loop()
    deadline = loop.time() + 18
    async with httpx.AsyncClient(headers={"User-Agent": CLIENT}, timeout=5) as client:
        for index, row in enumerate(pending):
            if loop.time() >= deadline:
                break
            if index:
                await asyncio.sleep(1.1)
            track = PublishedTrack.model_validate(row["data"])
            match = track.official
            image = None
            delay = timedelta(days=30)
            throttled = False
            public = row["visibility"] == "public"
            retry = False
            need_relations = not match or match.platform_links is None
            if public:
                try:
                    async with asyncio.timeout(9):
                        match, retry = await store_metadata(client, track, match)
                except (TimeoutError, httpx.HTTPError, KeyError, ValueError, TypeError) as error:
                    logger.warning("Store lookup failed (%s)", type(error).__name__)
                    retry = True
            try:
                async with asyncio.timeout(12):
                    if not match:
                        match = await find_recording(client, track)
                    if match and not match.cover_url:
                        if public and match.deezer_cover:
                            image = await store_cover(client, match.deezer_cover)
                            group = match.deezer_cover
                        if not image:
                            for group in match.groups:
                                image = await front_cover(client, group)
                                if image:
                                    break
                if match and image:
                    prefix = channel_prefix(row["channel"], row["generation"])
                    key = f"{prefix}/tracks/{track.id}-{row['document_id']}/official-{group}.jpg"
                    await asyncio.to_thread(storage.upload_bytes, key, image, "image/jpeg")
                    match.cover_url = AnyHttpUrl(storage.url(key))
            except Exception as error:
                retry = True
                status = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else None
                throttled = status in (429, 503)
                logger.warning("Recording or artwork lookup failed (%s)", status or type(error).__name__)
            if match and match.groups and need_relations and not throttled:
                try:
                    if not track.official:
                        await asyncio.sleep(1.1)
                    links = await recording_links(client, match.recording_id)
                    match.platform_links = {**links, **(match.platform_links or {})}
                except (httpx.HTTPError, KeyError, TypeError, ValueError) as error:
                    retry = True
                    status = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else None
                    throttled = status in (429, 503)
                    logger.warning("Platform lookup failed (%s)", type(error).__name__)
            if retry:
                delay = timedelta(minutes=10)
            update = {"metadata_retry_at": (datetime.now(UTC) + delay).isoformat()}
            if public:
                update["metadata_version"] = 1
            if match:
                update["official"] = match.model_dump(mode="json")
            await db.execute("""
                update music.import_tracks set data = data || %s
                where generation = %s and id = %s and data->>'audio_url' = %s
                  and document_id is not distinct from %s
                """, (Jsonb(update), row["generation"], track.id, str(track.audio_url), row["document_id"]))
            if throttled:
                break


async def maintain_storage(db, storage, *, archive_limit):
    retired = await one(db, "select channel_id, generation from music.media_deletions limit 1")
    if retired:
        prefix = channel_prefix(retired["channel_id"], retired["generation"]) + "/"
        objects = await asyncio.to_thread(storage.list_objects, prefix)
        await asyncio.to_thread(storage.delete_objects, list(objects))
        await db.execute("delete from music.media_deletions where generation = %s", (retired["generation"],))

    if datetime.now(UTC).minute < 2:
        for table in ("auth_limits", "sessions", "email_links"):
            await db.execute(f"delete from music.{table} where expires_at <= now()")

    archive = await one(db, """
        select c.id, i.generation, i.archive_url from music.imports i join music.channels c using (generation)
        cross join lateral (
            select count(*) as total,
                count(*) filter (where t.data->>'audio_url' is null) as pending,
                sum((t.data->>'size')::bigint) as bytes
            from music.import_tracks t where t.generation = i.generation
        ) stats
        where c.status = 'approved' and c.tier = 'featured'
        and i.scan_started is null and i.scan_at > now() and stats.total > 0 and stats.pending = 0
        and (%s::bigint is null or (i.archive_check_at <= now() and stats.bytes <= %s))
        order by i.archive_check_at limit 1
        """, (archive_limit, archive_limit))
    if archive is None:
        return
    await db.execute("""
        update music.imports set archive_check_at = now() + interval '30 minutes' where generation = %s
        """, (archive["generation"],))
    entries = await rows(db, "select data from music.import_tracks where generation = %s", (archive["generation"],))
    tracks = {track.id: track for entry in entries if (track := PublishedTrack.model_validate(entry["data"])).audio_url}
    prefix = channel_prefix(archive["id"], archive["generation"])
    if any(not str(track.audio_url).startswith(storage.url(prefix + "/tracks/")) for track in tracks.values()):
        raise ValueError("Track belongs to a different storage prefix")
    if os.getenv("S3_PUBLIC_READ") != "1":
        await asyncio.to_thread(storage.check_private, S3_PREFIX)
    existing = await asyncio.to_thread(storage.list_objects, prefix + "/archives/")
    with TemporaryDirectory(prefix="tynx-archive-") as directory:
        url = await asyncio.to_thread(publish_archive, storage, tracks, existing, prefix, archive["id"], Path(directory))
    await db.execute("update music.imports set archive_url = %s where generation = %s", (url, archive["generation"]))
    cutoff = datetime.now(UTC) - timedelta(minutes=20)
    keep = {url, archive["archive_url"]}
    stale = [key for key, obj in existing.items() if obj.last_modified < cutoff and storage.url(key) not in keep]
    if stale:
        await asyncio.to_thread(storage.delete_objects, stale)


async def collect_once(*, serverless=True):
    loop = asyncio.get_running_loop()
    started = loop.time()
    dsn = os.environ["SUPABASE_SYNC_DB_URL"]
    async with await psycopg.AsyncConnection.connect(
        dsn, autocommit=True, prepare_threshold=None, row_factory=dict_row, connect_timeout=5,
    ) as db:
        if not (await one(db, "select pg_try_advisory_lock(%s) as locked", (LOCK,)))["locked"]:
            return {"busy": True}
        channel = await one(db, f"""
            select {CHANNEL_FIELDS} from music.channels c left join music.imports i using (generation)
            where c.status = 'approved' and (i.scan_at is null or i.scan_at <= now())
            order by i.scan_at nulls first, c.id limit 1
            """)
        audio_due = await one(db, """
            select 1 from music.import_tracks t join music.channels c using (generation)
            where c.status = 'approved' and t.data->>'audio_url' is null and t.retry_at <= now() limit 1
            """)
        check = await one(db, """
            select coalesce(c.id, ch.source_id) as id, c.telegram_channel_id,
                coalesce(c.telegram_invite, ch.source_invite) as telegram_invite, ch.job_id, ch.offset_id
            from music.channel_checks ch left join music.channels c on c.id = ch.channel_id
            where ch.status = 'queued' order by ch.updated_at, ch.channel_id limit 1
            """)
        transferred = 0
        with collector_bucket() as storage:
            if channel or audio_due or check:
                tg = TelegramClient(
                    StringSession(os.environ["TG_SESSION"]), int(os.environ["API_ID"]), os.environ["API_HASH"],
                    receive_updates=False, timeout=8, connection_retries=1, request_retries=1, flood_sleep_threshold=0,
                )
                cache = {}
                try:
                    await tg.connect()
                    if not await tg.is_user_authorized():
                        if check:
                            await db.execute("""
                                update music.channel_checks
                                set status = 'failed', source_invite = null,
                                    error = 'The Telegram sync account needs to sign in again.', updated_at = now()
                                where job_id = %s
                                """, (check["job_id"],))
                        raise RuntimeError("Telegram session is unauthorized")
                    if check:
                        await check_channel_data(tg, db, check)
                    if (channel or audio_due) and os.getenv("S3_PUBLIC_READ") != "1":
                        await asyncio.to_thread(storage.check_private, S3_PREFIX)
                    if audio_due and await next_audio(tg, db, storage, cache, priority_only=True):
                        transferred += 1
                    if channel and loop.time() - started < 45:
                        try:
                            # Give other channels a turn even when this Telegram source keeps failing.
                            prefix = channel_prefix(channel["id"], channel["generation"])
                            if not await one(db, "select 1 from music.imports where generation = %s", (channel["generation"],)):
                                await seed_import(db, storage, channel, prefix)
                            await db.execute("""
                                update music.imports set scan_at = now() + interval '5 minutes' where generation = %s
                                """, (channel["generation"],))
                            entity = await telegram_entity(tg, db, channel, cache)
                            await discover_page(tg, db, storage, channel, entity, prefix, started + 30)
                        except Exception as error:
                            logger.warning("Telegram metadata import failed (%s)", type(error).__name__)
                    while loop.time() - started < 45 and await next_audio(tg, db, storage, cache):
                        transferred += 1
                finally:
                    await tg.disconnect()
            if loop.time() - started < 45:
                await maintain_storage(db, storage, archive_limit=64 * 1024**2 if serverless else None)
            if loop.time() - started < 30:
                try:
                    await index_public_track(db, storage)
                except Exception as error:
                    logger.warning("Stored track tag lookup failed (%s)", type(error).__name__)
            if loop.time() - started < 45:
                try:
                    await enrich_tracks(db, storage)
                except Exception as error:
                    logger.warning("Track metadata update failed (%s)", type(error).__name__)
        return {"busy": False, "discovery": bool(channel), "audio_attempts": transferred}


if __name__ == "__main__":
    print(asyncio.run(collect_once(serverless=False)))
