import unittest
from unittest.mock import AsyncMock, patch

import httpx

from lyrics import find_lyrics, parse_lrc


def record(identifier, title, artist, duration, *, timed=None, plain=None):
    return {
        "id": identifier, "trackName": title, "artistName": artist, "duration": duration,
        "syncedLyrics": timed, "plainLyrics": plain,
    }


class LyricsTest(unittest.IsolatedAsyncioTestCase):
    async def lookup(self, title, artist, duration, search):
        def respond(request):
            self.assertIn("TTV Music", request.headers["User-Agent"])
            return httpx.Response(200, json=search(request.url.params))

        with patch("lyrics.asyncio.sleep", new_callable=AsyncMock):
            async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
                return await find_lyrics(client, title, artist, duration)

    async def test_selects_correct_duration_instead_of_first_result(self):
        candidates = [
            record(1, "WHERE WAS YOU", "Travis Scott", 260, timed="[00:02]Wrong version"),
            record(2, "WHERE WAS YOU", "Travis Scott", 272, timed="[00:03]Right version"),
        ]
        result = await self.lookup("WHERE WAS YOU", "Travis Scott", 272, lambda _: candidates)
        self.assertEqual(result, {"status": "synced", "lines": [{"time": 3, "text": "Right version"}]})

    async def test_retries_with_clean_title_and_lead_artist(self):
        candidate = record(1, "DIE4U", "Amin Tijay", 215, timed="[00:01]Matching line")
        result = await self.lookup("DIE4U (OFFICIAL AUDIO)", "Amin Tijay & Lil Deafo", 215.4,
            lambda params: [candidate] if dict(params) == {"track_name": "DIE4U", "artist_name": "Amin Tijay"} else [])
        self.assertEqual(result["status"], "synced")

    async def test_recovers_truncated_title_and_embedded_artist(self):
        candidate = record(1, "walk away as the door slams", "Lil Peep", 161, timed="[00:01]Line")
        result = await self.lookup("Lil Peep - walk away as the door slams (feat. Lil…", "", 161,
            lambda params: [candidate] if params.get("track_name") == "walk away as the door slams" else [])
        self.assertEqual(result["status"], "synced")

    async def test_tries_a_title_keyword_when_full_title_has_a_typo(self):
        candidate = record(1, "Midnight Drive", "Test Artist", 180, timed="[00:01]Line")
        result = await self.lookup("Midnigt Drive", "Test Artis", 180,
            lambda params: [candidate] if params.get("track_name") == "Drive" else [])
        self.assertEqual(result["status"], "synced")

    async def test_rejects_another_artist_and_another_edition(self):
        candidates = [
            record(1, "Bahar", "Other Artist", 329, timed="[00:05]Wrong song"),
            record(2, "Bahar (Live)", "Radio Tehran", 329, timed="[00:06]Wrong edition"),
        ]
        result = await self.lookup("Bahar", "Radio Tehran", 329, lambda _: candidates)
        self.assertEqual(result, {"status": "missing"})

    async def test_rejects_ambiguous_match_without_artist(self):
        candidates = [record(index, "Bahar", f"Artist {index}", 225, timed="[00:03]Line") for index in (1, 2)]
        self.assertEqual(await self.lookup("Bahar", "", 225, lambda _: candidates), {"status": "missing"})

    async def test_plain_text_fallback_does_not_use_wrong_duration_for_sync(self):
        candidate = record(1, "Bahar", "Radio Tehran", 328, timed="[00:03]Line", plain="Line")
        result = await self.lookup("Bahar", "Radio Tehran", 300, lambda _: [candidate])
        self.assertEqual(result, {"status": "plain", "text": "Line"})

    def test_lrc_offsets_multiple_timestamps_and_blank_cues(self):
        self.assertEqual(parse_lrc("[00:12.50][00:03.5]<00:03.5>سلام\n[offset:+500]\n[00:05]\n[01:12]Out of range", 20), [
            {"time": 3, "text": "سلام"}, {"time": 4.5, "text": ""}, {"time": 12, "text": "سلام"},
        ])

    async def test_album_lookup_checks_timing_and_falls_back_to_search(self):
        def respond(request):
            if request.url.path == "/api/get":
                self.assertEqual(request.url.params["album_name"], "Album")
                return httpx.Response(200, json=record(1, "Song", "Artist", 170, timed="[00:01]Album"))
            return httpx.Response(200, json=[record(2, "Song", "Artist", 180, timed="[00:01]Search")])

        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            for duration, line in [(170, "Album"), (180, "Search")]:
                result = await find_lyrics(client, "Song", "Artist", duration, album="Album")
                self.assertEqual(result["lines"][0]["text"], line)
