"""Look up track credits, artwork and links in commercial catalogs."""
import asyncio
import re
from dataclasses import dataclass

import httpx
from pydantic import AnyHttpUrl

from library import OfficialMetadata, Track
from lyrics import ARTIST_SEPARATOR, clean_title, normalized, similar
from scripts.official_metadata import MAX_BYTES, VARIANT, jpeg_cover, search_terms


@dataclass(frozen=True)
class Song:
    source: str
    id: int
    title: str
    artist: str
    seconds: float
    album: str
    cover: str = ""


def best_song(songs, title, artist, duration):
    # Store catalogs include clips, covers and alternate editions. Require independent timing.
    if not artist or not duration or not normalized(title):
        return None
    expected = normalized(clean_title(title))
    lead = normalized(ARTIST_SEPARATOR.split(artist, maxsplit=1)[0])
    variants = set(VARIANT.findall(normalized(title)))
    candidates = []
    for song in songs:
        delta = abs(song.seconds - duration)
        if delta > 3 or not song.id or not song.artist:
            continue
        if set(VARIANT.findall(normalized(song.title))) != variants:
            continue
        name = similar(expected, normalized(clean_title(song.title)))
        primary = normalized(ARTIST_SEPARATOR.split(song.artist, maxsplit=1)[0])
        credit = max(similar(normalized(artist), normalized(song.artist)), similar(lead, primary))
        # Losing a second credited artist can change which recording we link.
        if song.source == "apple" and normalized(artist) != normalized(song.artist):
            credits = normalized(song.artist + " " + song.title)
            if any(normalized(part) not in credits for part in ARTIST_SEPARATOR.split(artist)[1:]):
                continue
        if name < .92 or credit < .9 or (name < 1 and credit < 1):
            continue
        if (name < 1 or credit < 1) and delta > 2:
            continue
        candidates.append(((name + credit, -delta), primary, song))
    if not candidates or len({primary for _, primary, _ in candidates}) != 1:
        return None
    return max(candidates, key=lambda item: item[0])[2]


async def search_store(client, source, query, title, artist, duration):
    if source == "apple":
        response = await client.get("https://itunes.apple.com/search",
                                    params={"term": query, "entity": "song", "limit": 12})
        response.raise_for_status()
        songs = [Song(source, row["trackId"], row["trackName"], row["artistName"],
                      (row.get("trackTimeMillis") or 0) / 1000, row.get("collectionName", ""))
                 for row in response.json()["results"] if row.get("kind") == "song"]
    else:
        response = await client.get("https://api.deezer.com/search", params={"q": query, "limit": 12})
        response.raise_for_status()
        songs = [Song(source, row["id"], row["title"], row["artist"]["name"], row["duration"],
                      row["album"]["title"], row["album"].get("md5_image", ""))
                 for row in response.json()["data"]]
    return best_song(songs, title, artist, duration)


async def store_metadata(client: httpx.AsyncClient, track: Track, match: OfficialMetadata | None):
    title, artist = (match.title, match.artist) if match else search_terms(track)
    lead = ARTIST_SEPARATOR.split(artist, maxsplit=1)[0].strip()
    if not normalized(lead) or not normalized(title) or not track.duration:
        return match, False
    featured = re.search(r"[\[(](?:feat|ft)\.?\s+([^\])]+)", track.title, re.IGNORECASE)
    query = f"{lead} {title}"[:180]
    results = await asyncio.gather(
        *(search_store(client, source, query, title, artist, track.duration) for source in ("deezer", "apple")),
        return_exceptions=True,
    )
    failed = any(isinstance(result, Exception) for result in results)
    deezer, apple = (result if isinstance(result, Song) else None for result in results)
    if apple and featured:
        credits = normalized(apple.artist + " " + apple.title)
        if any(normalized(part) not in credits for part in ARTIST_SEPARATOR.split(featured[1])):
            apple = None
    if apple and deezer and abs(apple.seconds - deezer.seconds) > 3:
        return match, failed
    song = apple or deezer
    if not song:
        return match, failed
    if not match:
        # Deezer search only lists the first performer. Check collaborators before replacing tags.
        singer = song.artist
        multiple = normalized(artist) != normalized(singer) and len(ARTIST_SEPARATOR.split(artist)) > 1
        if not apple and (multiple or featured):
            response = await client.get(f"https://api.deezer.com/track/{int(song.id)}")
            response.raise_for_status()
            people = [person["name"] for person in response.json()["contributors"]
                      if person.get("role") in {"Main", "Featured"}]
            credits = normalized(" ".join(people) + " " + song.title)
            expected = ARTIST_SEPARATOR.split(artist)
            if featured:
                expected.extend(ARTIST_SEPARATOR.split(featured[1]))
            if not people or any(normalized(part) not in credits for part in expected):
                return None, failed
            singer = ", ".join(dict.fromkeys(people))
        match = OfficialMetadata(title=song.title, artist=singer, recording_id=f"{song.source}:{song.id}",
                                 groups=(), platform_links={})
    match.album = song.album or match.album
    if apple:
        links = match.platform_links or {}
        links.setdefault("apple", AnyHttpUrl(f"https://music.apple.com/us/song/{int(apple.id)}"))
        match.platform_links = links
    if deezer:
        match.deezer_cover = deezer.cover or match.deezer_cover
    return match, failed


async def store_cover(client, digest):
    if not re.fullmatch("[a-f0-9]{32}", digest):
        return None
    url = f"https://cdn-images.dzcdn.net/images/cover/{digest}/500x500-000000-80-0-0.jpg"
    async with client.stream("GET", url, follow_redirects=False) as response:
        if response.status_code == 404:
            return None
        response.raise_for_status()
        data = bytearray()
        async for chunk in response.aiter_bytes():
            if len(data) + len(chunk) > MAX_BYTES:
                return None
            data.extend(chunk)
        return jpeg_cover(data)
