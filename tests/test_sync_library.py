import unittest
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, Mock, call, patch

from botocore.exceptions import ReadTimeoutError
from telethon import errors
from telethon.tl.types import Channel

from library import Library
from storage import S3_PREFIX
from scripts.sync_library import S3Bucket, StoredObject, music_tags, sync_library


class MusicTagsTest(unittest.TestCase):
    @patch("scripts.sync_library.File")
    def test_prefers_original_release_and_preserves_multiple_genres(self, read_file):
        read_file.return_value.tags = {
            "genre": ["Rock", "Indie"], "originaldate": ["1996-05-01"], "date": ["2024"],
        }
        self.assertEqual(music_tags("reissue.mp3"), ("Rock; Indie", 1996))

    @patch("scripts.sync_library.File")
    def test_missing_or_unusable_dates_do_not_create_a_decade(self, read_file):
        read_file.return_value.tags = {"date": ["unknown", "2099"]}
        self.assertEqual(music_tags("untagged.mp3"), ("", None))


class ListObjectsTest(unittest.TestCase):
    def setUp(self):
        self.bucket = S3Bucket.__new__(S3Bucket)
        self.bucket.name = "music"
        self.bucket.client = Mock()
        self.list_page = self.bucket.client.list_objects_v2
        self.prefix = f"{S3_PREFIX}/channel/"
        self.params = {"Bucket": "music", "Prefix": self.prefix}
        self.timeout = ReadTimeoutError(endpoint_url="https://storage.example/music")

    def test_retries_a_smaller_page_at_the_same_position(self):
        date = datetime(2026, 12, 1, tzinfo=UTC)
        keys = [self.prefix + "index.json", self.prefix + "tracks/1.mp3"]
        self.list_page.side_effect = [
            {"Contents": [{"Key": keys[0], "Size": 20, "LastModified": date}],
             "IsTruncated": True, "NextContinuationToken": "resume"},
            self.timeout,
            {"Contents": [{"Key": keys[1], "Size": 100, "LastModified": date}],
             "IsTruncated": False},
        ]

        self.assertEqual(self.bucket.list_objects(self.prefix), {
            keys[0]: StoredObject(20, date),
            keys[1]: StoredObject(100, date),
        })
        self.assertEqual(self.list_page.call_args_list, [
            call(**self.params, MaxKeys=100),
            call(**self.params, MaxKeys=100, ContinuationToken="resume"),
            call(**self.params, MaxKeys=50, ContinuationToken="resume"),
        ])

    def test_stops_after_the_smallest_page_times_out(self):
        self.list_page.side_effect = self.timeout

        with self.assertRaises(ReadTimeoutError):
            self.bucket.list_objects(self.prefix)
        self.assertEqual([args.kwargs["MaxKeys"] for args in self.list_page.call_args_list],
                         [100, 50, 25])

    def test_rejects_an_incomplete_listing_with_no_continuation(self):
        self.list_page.return_value = {"IsTruncated": True}

        with self.assertRaisesRegex(RuntimeError, "did not advance"):
            self.bucket.list_objects(self.prefix)


class ArchiveTest(unittest.IsolatedAsyncioTestCase):
    async def test_only_featured_channels_build_archives(self):
        tg = Mock()
        storage = Mock()
        name = "playlist"
        entity = Mock(spec=Channel)
        entity.title = "Playlist"
        tg.get_entity = AsyncMock(return_value=entity)

        async def no_tracks(*args, **kwargs):
            for track in ():
                yield track

        tg.iter_messages = no_tracks
        old_zip = f"{S3_PREFIX}/{name}/archives/old/playlist.zip"
        storage.list_objects.return_value = {old_zip: Mock()}
        storage.url.side_effect = lambda key: f"https://storage.example/music/{key}"
        zip_url = "https://storage.example/music/playlist.zip"
        with patch("scripts.sync_library.publish_archive", return_value=zip_url) as build:
            await sync_library(tg, storage, name, Path("."), featured=False)
            build.assert_not_called()
            storage.delete_objects.assert_called_once_with([old_zip])
            self.assertIsNone(Library.model_validate_json(storage.upload_bytes.call_args.args[1]).archive_url)
            await sync_library(tg, storage, name, Path("."), featured=True)
            build.assert_called_once()
            self.assertEqual(str(Library.model_validate_json(storage.upload_bytes.call_args.args[1]).archive_url), zip_url)


class TelegramDownloadTest(unittest.IsolatedAsyncioTestCase):
    async def sync_with_timeout(self, *, timeout_on_cover):
        tg = Mock()
        storage = Mock()
        storage.list_objects.return_value = {}
        if not timeout_on_cover:
            storage.list_objects.return_value = {f"{S3_PREFIX}/playlist/index.json": Mock()}
            storage.read_index.return_value = Library(channel="playlist", channel_title="Playlist", tracks={})
        storage.url.side_effect = lambda key: f"https://storage.example/music/{key}"
        entity = Mock(spec=Channel, title="Playlist")
        messages = [Mock(id=i, date=datetime(2026, 12, 1, tzinfo=UTC)) for i in (1, 2)]
        for message in messages:
            message.document.id = message.id
            message.document.thumbs = [Mock(w=200, h=200)] if timeout_on_cover and message.id == 1 else []
            message.file.configure_mock(ext=".mp3", title=f"Track {message.id}", performer="", duration=1,
                                        size=5, mime_type="audio/mpeg")

        async def iter_messages(*args, **kwargs):
            for message in messages:
                yield message

        async def download(message, *, file, thumb, progress_callback):
            if message.id == 1 and (thumb is not None) == timeout_on_cover:
                raise errors.TimeoutError(request=None)
            Path(file).write_bytes(b"audio")
            return file

        tg.iter_messages = iter_messages
        tg.download_media = AsyncMock(side_effect=download)
        tg.download_profile_photo = AsyncMock(return_value=None)
        with (
            TemporaryDirectory() as workspace,
            patch("scripts.sync_library.asyncio.sleep", new_callable=AsyncMock),
            patch("scripts.sync_library.read_embedded_cover", return_value=None),
        ):
            args = (tg, storage, "playlist", Path(workspace))
            if timeout_on_cover:
                await sync_library(*args, featured=False, entity=entity)
            else:
                with self.assertRaisesRegex(RuntimeError, "Telegram audio download failed for 1 track"):
                    await sync_library(*args, featured=True, entity=entity)
        return storage

    async def test_stages_later_tracks_but_preserves_the_index_when_audio_times_out(self):
        storage = await self.sync_with_timeout(timeout_on_cover=False)
        self.assertEqual(storage.upload_file.call_count, 1)
        self.assertIn("/tracks/2-2/", storage.upload_file.call_args.args[0])
        storage.upload_bytes.assert_not_called()
        storage.delete_objects.assert_not_called()

    async def test_publishes_audio_when_only_the_thumbnail_times_out(self):
        storage = await self.sync_with_timeout(timeout_on_cover=True)
        self.assertEqual(storage.upload_file.call_count, 2)
        index = Library.model_validate_json(storage.upload_bytes.call_args.args[1])
        self.assertEqual(set(index.tracks), {1, 2})
        self.assertIsNone(index.tracks[1].cover_url)
