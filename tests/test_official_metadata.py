import io
import unittest
from unittest.mock import patch
from uuid import uuid4

import httpx
from PIL import Image

from library import Track
from scripts.official_metadata import best_recording, find_recording, front_cover, recording_links


def record(artist="Mitski", **extra):
    return {
        "id": str(uuid4()), "title": "Nobody", "length": 193426,
        "artist-credit": [{"artist": {"name": artist}}],
        "releases": [{"title": "Be the Cowboy", "status": "Official",
                      "release-group": {"id": str(uuid4()), "primary-type": "Album"}}],
        **extra,
    }


class OfficialMetadataTest(unittest.IsolatedAsyncioTestCase):
    async def test_filename_and_single_before_album(self):
        studio = record()
        single = str(uuid4())
        studio["releases"].append({"title": "Nobody", "status": "Official",
                                   "release-group": {"id": single, "primary-type": "Single"}})

        def respond(request):
            self.assertEqual(request.url.params["query"], 'artist:"Mitski" AND recording:"nobody"')
            return httpx.Response(200, json={"recordings": [record(length=177000), studio]})

        track = Track(id=2, title="Mitski - nobody (Official Audio) @channel", artist="", duration=193,
                      ext=".mp3", size=5, date="", cover=True)
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            match = await find_recording(client, track)
        self.assertEqual((match.title, match.artist, match.groups[0]), ("Nobody", "Mitski", single))

    async def test_short_retry_after_then_title_and_duration_lookup(self):
        track = Track(id=2, title="nobody", artist="", duration=193, ext=".mp3", size=5, date="", cover=False)
        responses = iter([httpx.Response(503, headers={"Retry-After": "1"}),
                          httpx.Response(200, json={"recordings": [record()]})])

        def respond(request):
            self.assertIn("dur:[191000 TO 195000]", request.url.params["query"])
            return next(responses)

        with patch("scripts.official_metadata.asyncio.sleep") as sleep:
            async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
                self.assertEqual((await find_recording(client, track)).artist, "Mitski")
            sleep.assert_awaited_once_with(1.5)

    def test_incomplete_or_conflicting_evidence(self):
        unofficial = record()
        unofficial["releases"][0]["status"] = "Bootleg"
        for wrong in [record(disambiguation="live; SiriusXM"), record(title="Nobody (remix)"),
                      record("Another artist"), record(video=True), record(length=238000), unofficial]:
            self.assertIsNone(best_recording([wrong], "Nobody", "Mitski", 193))
        self.assertIsNone(best_recording([record(), record("Other")], "Nobody", "", 193))
        self.assertIsNone(best_recording([record()], "Nobody", "", 0))
        self.assertIsNone(best_recording([record()], "Nobody", "Mitski & Other", 193))
        self.assertEqual(best_recording([record()], "Nobody", "", 193).artist, "Mitski")

    def test_full_credit(self):
        duet = record()
        duet["artist-credit"][0]["joinphrase"] = " feat. "
        duet["artist-credit"].append({"artist": {"name": "Guest"}})
        match = best_recording([duet], "Nobody", "Mitski x Guest", 193)
        self.assertEqual(match.artist, "Mitski feat. Guest")

    async def test_recording_links_only_include_individual_tracks(self):
        recording = str(uuid4())
        expected = {"apple": "https://music.apple.com/us/album/nobody/123?i=456",
                    "spotify": "https://open.spotify.com/track/abc123",
                    "youtube_music": "https://music.youtube.com/watch?v=abc_123-XYZ",
                    "soundcloud": "https://soundcloud.com/mitski/nobody"}
        urls = ["https://open.spotify.com/album/abc", "https://music.apple.com/us/album/nobody/123",
                "https://music.youtube.com/playlist?list=abc_123-XYZ",
                "https://soundcloud.com.example/mitski/nobody", *expected.values()]

        def respond(request):
            self.assertTrue(request.url.path.endswith("/" + recording))
            self.assertEqual(request.url.params["inc"], "url-rels")
            return httpx.Response(200, json={"relations": [{"url": {"resource": url}} for url in urls]})

        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            links = await recording_links(client, recording)
        self.assertEqual({name: str(url) for name, url in links.items()}, expected)

    async def test_verified_archive_thumbnail(self):
        data = io.BytesIO()
        Image.new("RGB", (800, 800), "blue").save(data, "PNG")

        def respond(request):
            if request.url.host == "coverartarchive.org":
                return httpx.Response(307, headers={"Location": "https://cdn.archive.org/image"})
            return httpx.Response(200, content=data.getvalue())

        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            cover = await front_cover(client, str(uuid4()))
        with Image.open(io.BytesIO(cover)) as image:
            self.assertEqual((image.format, image.size), ("JPEG", (500, 500)))

    async def test_invalid_or_missing_artwork(self):
        for response in [httpx.Response(404), httpx.Response(200, content=b"bad"),
                         httpx.Response(302, headers={"Location": "https://other.example/image"})]:
            async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: response)) as client:
                self.assertIsNone(await front_cover(client, str(uuid4())))
