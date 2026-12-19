import unittest

import httpx

from library import OfficialMetadata, Track
from scripts.catalog_match import (
    Song,
    best_song,
    store_cover,
    store_metadata,
)


class CatalogMatchTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.track = Track(id=2, title="Khaan", artist="Hiphopologist", duration=178,
                           ext=".mp3", size=5, date="", cover=False)
        self.deezer = {"id": 123, "title": "Khaan", "artist": {"name": "Hiphopologist"},
                       "duration": 178, "album": {"title": "Khaan", "md5_image": "a" * 32}}
        self.apple = {"kind": "song", "trackId": 456, "artistName": "Hiphopologist", "trackName": "Khaan",
                      "trackTimeMillis": 178300, "collectionName": "Khaan"}

    async def lookup(self, apple, deezer, previous=None):
        def respond(request):
            if request.url.host == "itunes.apple.com":
                return apple
            if request.url.path == "/track/123":
                return httpx.Response(200, json={"contributors": [{"name": "Hiphopologist", "role": "Main"},
                                                                  {"name": "Guest", "role": "Featured"}]})
            return deezer

        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await store_metadata(client, self.track, previous)

    async def test_store_results_combine_without_replacing_verified_credits(self):
        old = OfficialMetadata(title="Khaan", artist="Hiphopologist", recording_id="old", groups=("group",))
        result, failed = await self.lookup(httpx.Response(200, json={"results": [self.apple]}),
                                           httpx.Response(200, json={"data": [self.deezer]}), old)
        self.assertFalse(failed)
        self.assertEqual(result.recording_id, "old")
        self.assertEqual(result.deezer_cover, "a" * 32)
        self.assertEqual(str(result.platform_links["apple"]), "https://music.apple.com/us/song/456")

    async def test_outage_keeps_other_result_and_retries(self):
        self.track.title = "Khaan (feat. Guest)"
        result, failed = await self.lookup(httpx.Response(503), httpx.Response(200, json={"data": [self.deezer]}))
        self.assertTrue(failed)
        self.assertEqual(result.artist, "Hiphopologist, Guest")
        self.assertEqual(result.recording_id, "deezer:123")
        self.track.title = "Khaan"
        result, failed = await self.lookup(httpx.Response(200, json={"results": [self.apple]}),
                                           httpx.Response(200, json={"error": {"code": 4}}))
        self.assertTrue(failed)
        self.assertEqual(result.recording_id, "apple:456")

    async def test_unverified_guest_is_not_stripped(self):
        self.track.title = "Khaan (feat. Another Artist)"
        result, failed = await self.lookup(httpx.Response(200, json={"results": [self.apple]}),
                                           httpx.Response(200, json={"data": [self.deezer]}))
        self.assertFalse(failed)
        self.assertIsNone(result)

    def test_conflicts_and_duration(self):
        song = Song("apple", 1, "Reflections", "The Neighbourhood", 244, "Album")
        self.assertEqual(best_song([song], "Reflections", "The Neighborhood", 246), song)
        for title, artist, duration in [("Reflections", "Other", 244), ("Reflections (Live)", song.artist, 244),
                                        ("Reflections", song.artist, 110), ("Reflections", "", 244),
                                        ("Reflections", song.artist + " & Other", 244)]:
            self.assertIsNone(best_song([song], title, artist, duration))

    async def test_existing_spotify_link_survives_store_lookup(self):
        url = "https://open.spotify.com/track/abc123"
        old = OfficialMetadata(title="Khaan", artist="Hiphopologist", recording_id="old",
                               groups=("group",), platform_links={"spotify": url})
        result, failed = await self.lookup(httpx.Response(200, json={"results": [self.apple]}),
                                           httpx.Response(200, json={"data": []}), old)
        self.assertFalse(failed)
        self.assertEqual(str(result.platform_links["spotify"]), url)
        self.assertIn("apple", result.platform_links)

    async def test_rejects_external_cover_url(self):
        async with httpx.AsyncClient(transport=httpx.MockTransport(self.fail)) as client:
            self.assertIsNone(await store_cover(client, "https://example.com/image"))
