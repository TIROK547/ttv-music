"""Conservative recording matches and front artwork for the background collector."""
import asyncio
import re
from io import BytesIO
from uuid import UUID

import httpx
from PIL import Image, ImageOps
from pydantic import AnyHttpUrl

from library import OfficialMetadata, Track
from lyrics import ARTIST_SEPARATOR, clean_title, normalized, similar

RECORDINGS = "https://musicbrainz.org/ws/2/recording"
MAX_BYTES = 3 * 1024**2
VARIANT = re.compile(r"\b(remix|live|acoustic|sped up|slowed|nightcore|instrumental|karaoke|demo|radio edit|extended mix)\b")


def search_terms(track: Track) -> tuple[str, str]:
    def clean(value):
        return re.sub(r"(?:https?://|www\.|@)\S+", "", value, flags=re.I).strip(" |")

    artist = clean(track.artist)
    if normalized(artist) in {"unknown", "unknown artist", "various artists"}:
        artist = ""
    raw_title = clean(track.title).replace("_", " ")
    title = clean_title(raw_title)
    if set(VARIANT.findall(normalized(raw_title))) != set(VARIANT.findall(normalized(title))):
        title = raw_title
    parts = re.split(r"\s[-–—]\s", title, maxsplit=1)
    if len(parts) == 2 and (not artist or normalized(parts[0]) == normalized(artist)):
        artist, title = artist or parts[0], parts[1]
    return title.strip(), artist.strip()


def release_groups(recording):
    choices = {}
    for release in recording.get("releases", []):
        group = release.get("release-group") or {}
        kind = group.get("primary-type")
        if release.get("status") != "Official" or kind not in {"Album", "Single", "EP"}:
            continue
        if set(group.get("secondary-types") or ()) & {"Compilation", "Live", "DJ-mix", "Mixtape/Street"}:
            continue
        if not group.get("id"):
            continue
        single = kind == "Single" and normalized(release["title"]) == normalized(recording["title"])
        rank = (not single, release.get("date") or "9999")
        key = str(UUID(group["id"]))
        choices[key] = min(rank, choices.get(key, rank))
    return tuple(sorted(choices, key=choices.get)[:2])


def best_recording(records, title, artist, duration):
    expected = normalized(title)
    performers = [normalized(part) for part in ARTIST_SEPARATOR.split(artist) if normalized(part)]
    variants = set(VARIANT.findall(expected))
    candidates = []
    for record in records:
        name = record.get("title", "").strip()
        credits = record.get("artist-credit") or []
        if not credits or not name or record.get("video"):
            continue
        names = [c.get("name") or c["artist"]["name"] for c in credits]
        singer = "".join(n + c.get("joinphrase", "") for n, c in zip(names, credits)).strip()
        if not singer or normalized(singer) in {"unknown", "unknown artist", "various artists"}:
            continue
        actual = normalized(clean_title(name))
        version = actual + " " + normalized(record.get("disambiguation") or "")
        if variants != set(VARIANT.findall(version)):
            continue
        title_score = similar(expected, actual)
        artist_score = similar(normalized(artist), normalized(singer))
        if performers:
            aliases = [normalized(n) for n in names + [c["artist"]["name"] for c in credits]]
            artist_score = max(artist_score, min(max(similar(p, a) for a in aliases) for p in performers))
        if title_score < .92 or (artist and artist_score < .9):
            continue
        length = record.get("length")
        delta = abs(length / 1000 - duration) if length and duration else None
        if delta is not None and delta > 4:
            continue
        # A missing artist or a spelling correction needs independent timing evidence.
        if not artist or title_score < 1 or artist_score < 1:
            if delta is None or delta > 2 or (not artist and title_score < 1):
                continue
        groups = release_groups(record)
        if groups:
            match = OfficialMetadata(title=name, artist=singer, recording_id=str(UUID(record["id"])), groups=groups)
            candidates.append(((title_score + artist_score, -(delta if delta is not None else 5)), match))
    if not candidates or len({normalized(m.artist) for _, m in candidates}) > 1:
        return None
    return max(candidates, key=lambda pair: pair[0])[1]


async def find_recording(client: httpx.AsyncClient, track: Track) -> OfficialMetadata | None:
    title, artist = search_terms(track)
    if not normalized(title) or (not artist and (not track.duration or re.fullmatch(r"Track \d+", title))):
        return None

    def quoted(value):
        return '"' + value[:160].replace('\\', ' ').replace('"', ' ') + '"'

    query = "recording:" + quoted(title)
    if artist:
        lead = ARTIST_SEPARATOR.split(artist, maxsplit=1)[0].strip()
        query = "artist:" + quoted(lead or artist) + " AND " + query
    else:
        ms = round(track.duration * 1000)
        query += f" AND dur:[{ms - 2000} TO {ms + 2000}]"
    params = {"query": query, "fmt": "json", "limit": 8}
    response = await client.get(RECORDINGS, params=params)
    # MusicBrainz sometimes reports a brief global capacity limit. Retry once
    # only when the server suggests a short delay, then defer to the collector.
    retry = response.headers.get("Retry-After")
    if response.status_code == 503 and retry in {"1", "2", "3"}:
        await asyncio.sleep(int(retry) + .5)
        response = await client.get(RECORDINGS, params=params)
    response.raise_for_status()
    data = response.json()
    # Title-only matches cannot safely ignore other artists outside this page.
    if not artist and data.get("count", 0) > len(data["recordings"]):
        return None
    return best_recording(data["recordings"], title, artist, track.duration)


# Only accept links to individual tracks on the matched recording.
TRACK_URLS = {
    "apple": re.compile(r"https://music\.apple\.com/(?:[a-z]{2}/)?(?:song/(?:[^/?#]+/)?\d+|album/[^/?#]+/\d+\?i=\d+)"),
    "spotify": re.compile(r"https://open\.spotify\.com/track/[a-zA-Z0-9]+"),
    "soundcloud": re.compile(r"https://soundcloud\.com/[\w-]+/[\w-]+"),
    "youtube_music": re.compile(r"https://music\.youtube\.com/watch\?v=[a-zA-Z0-9_-]{11}"),
}


async def recording_links(client: httpx.AsyncClient, recording_id: str) -> dict[str, AnyHttpUrl]:
    response = await client.get(f"{RECORDINGS}/{UUID(recording_id)}", params={"inc": "url-rels", "fmt": "json"})
    response.raise_for_status()
    links = {}
    for relation in response.json().get("relations", []):
        url = relation.get("url", {}).get("resource", "")
        for platform, pattern in TRACK_URLS.items():
            if pattern.fullmatch(url):
                links.setdefault(platform, AnyHttpUrl(url))
    return links


def jpeg_cover(data):
    try:
        with Image.open(BytesIO(data), formats=["JPEG", "PNG", "WEBP"]) as image:
            if min(image.size) < 100 or max(image.size) > 2048:
                return None
            cover = ImageOps.exif_transpose(image).convert("RGB")
            cover.thumbnail((500, 500), Image.Resampling.LANCZOS)
            output = BytesIO()
            cover.save(output, "JPEG", quality=92)
            return output.getvalue()
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        return None


async def front_cover(client: httpx.AsyncClient, group: str) -> bytes | None:
    url = httpx.URL(f"https://coverartarchive.org/release-group/{UUID(group)}/front-500")
    for _ in range(5):
        async with client.stream("GET", url, follow_redirects=False) as response:
            if response.is_redirect:
                url = url.join(response.headers["location"])
                if url.scheme != "https" or not (url.host in {"coverartarchive.org", "archive.org"}
                                                  or url.host.endswith(".archive.org")):
                    return None
                continue
            if response.status_code == 404:
                return None
            response.raise_for_status()
            image = bytearray()
            async for chunk in response.aiter_bytes():
                if len(image) + len(chunk) > MAX_BYTES:
                    return None
                image.extend(chunk)
            return jpeg_cover(image)
    return None
