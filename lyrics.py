import asyncio
import re
import unicodedata
from difflib import SequenceMatcher

import httpx

SEARCH_URL = "https://lrclib.net/api/search"
CLIENT = "TTV Music/1.0 (https://music.tirok.ir)"
ARTIST_SEPARATOR = re.compile(r"\s*(?:[,،，&;/+•\x00]|\s+(?:x|with|and|feat\.?|ft\.?)\s+)\s*", re.I)
EDITION = re.compile(
    r"(?:[\[(]|\s[-–—]\s)\s*([^\])]*(?:remix|\blive\b|acoustic|sped[ -]up|slowed|nightcore|instrumental|karaoke)[^\])]*)(?:[\])]|$)",
    re.I,
)
TIMESTAMP = re.compile(r"\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]")
WORD_STAMP = re.compile(r"<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>")
CHARACTERS = str.maketrans("يك$", "یکs")


def normalized(value: str) -> str:
    value = unicodedata.normalize("NFKD", value.casefold()).translate(CHARACTERS)
    value = "".join(char for char in value if unicodedata.category(char) not in {"Mn", "Cf"})
    return " ".join(re.findall(r"[^\W_]+", value, re.UNICODE))


def clean_title(title: str) -> str:
    title = re.sub(r"[\[(][^\])]*(?:official|music video|visuali[sz]er|lyrics?|\bfeat\b|\bft\b|\.(?:ir|com|net)\b)[^\])]*(?:[\])]|$)", " ", title, flags=re.I)
    return re.sub(r"\s*[-–—|]\s*(?:official (?:audio|video)|lyrics?|visuali[sz]er)$", "", title, flags=re.I).strip(" .…")


def similar(expected: str, actual: str, *, prefix: bool = False) -> float:
    if not expected or not actual:
        return 0
    if expected == actual:
        return 1
    short, long = sorted((expected, actual), key=len)
    if len(short) >= 5 and (short.replace(" ", "") == long.replace(" ", "") or prefix and long.startswith(short + " ")):
        return .92
    ratio = SequenceMatcher(None, expected, actual, autojunk=False).ratio()
    return ratio if len(short) >= 5 and ratio >= .85 else 0


def parse_lrc(value: str, duration: float) -> list[dict]:
    offset = re.search(r"^\s*\[offset:\s*([+-]?\d{1,7})\s*\]", value, re.I | re.M)
    adjustment = int(offset[1]) / 1000 if offset else 0
    cues = {}
    for line in value.splitlines():
        line = line.strip()
        stamps = []
        while stamp := TIMESTAMP.match(line):
            minute, second, fraction = stamp.groups()
            stamps.append(int(minute) * 60 + int(second) + float("0." + (fraction or "0")))
            line = line[stamp.end():]
        text = WORD_STAMP.sub("", line).strip()
        for start in stamps:
            start = round(max(0, start - adjustment), 3)
            if start <= duration + 2 and (text or start not in cues):
                cues[start] = text
    if not any(cues.values()):
        return []
    return [{"time": start, "text": text} for start, text in sorted(cues.items())]


async def find_lyrics(client: httpx.AsyncClient, title: str, artist: str, duration: float, *, album: str = "") -> dict:
    raw_title = title.strip()
    artist = artist.strip()
    title = clean_title(raw_title)
    if not title:
        return {"status": "missing"}
    edition_match = EDITION.search(raw_title)
    edition = normalized(edition_match[1]) if edition_match else ""
    parts = re.split(r"\s[-–—]\s", title, maxsplit=1)
    if len(parts) == 2 and ((not artist and not edition) or normalized(parts[0]) == normalized(artist)):
        artist, title = artist or parts[0], parts[1]
    lead = ARTIST_SEPARATOR.split(artist, maxsplit=1)[0].strip()
    expected_title, expected_artist = normalized(title), normalized(artist)
    expected_lead = normalized(lead)
    if not expected_title:
        return {"status": "missing"}
    truncated = raw_title.endswith(("…", "..."))
    query_title = re.sub(r"\([^)]*$", "", title).strip() if truncated else title
    partial = normalized(query_title)
    title_words = query_title.split()
    keywords = [(word, lead) for word in sorted(title_words, key=len, reverse=True)[:2]
                if lead and len(title_words) > 1 and len(normalized(word)) >= 4]
    alternate = [(partial, expected_lead)] if partial and (partial, expected_lead) != (query_title.casefold(), lead.casefold()) else []
    searches = dict.fromkeys((
        (raw_title, artist), (title, artist), (query_title, lead), (query_title, ""),
        *alternate, ("", f"{query_title} {lead}".strip()), *keywords,
    ))
    # Exact album queries can find recordings outside LRCLIB's first search page.
    if album and artist and duration:
        try:
            response = await client.get("https://lrclib.net/api/get", headers={"User-Agent": CLIENT}, timeout=3,
                                        params={"track_name": raw_title, "artist_name": artist,
                                                "album_name": album, "duration": round(duration)})
            if response.is_success:
                item = response.json()
                if (isinstance(item, dict) and isinstance(item.get("duration"), (int, float))
                        and abs(item["duration"] - duration) <= 2
                        and normalized(item.get("trackName") or "") == normalized(raw_title)
                        and normalized(item.get("artistName") or "") == expected_artist
                        and isinstance(item.get("syncedLyrics"), str)):
                    if cues := parse_lrc(item["syncedLyrics"], duration):
                        return {"status": "synced", "lines": cues}
        except (httpx.HTTPError, ValueError):
            pass
    matches = {}
    for index, (track_name, artist_name) in enumerate(searches):
        if index:
            await asyncio.sleep(.2)
        params = {"track_name": track_name, "artist_name": artist_name} if track_name else {"q": artist_name}
        response = await client.get(SEARCH_URL, params=params, headers={"User-Agent": CLIENT})
        response.raise_for_status()
        records = response.json()
        if not isinstance(records, list):
            raise ValueError("Invalid LRCLIB search response")
        for record in records:
            if not isinstance(record, dict) or not isinstance(record.get("id"), int) or record["id"] in matches:
                continue
            name, singer = record.get("trackName"), record.get("artistName")
            if not isinstance(name, str) or not isinstance(singer, str):
                continue
            other_edition = EDITION.search(name)
            if edition != (normalized(other_edition[1]) if other_edition else ""):
                continue
            candidate_title, candidate_artist = normalized(clean_title(name)), normalized(singer)
            title_match = similar(expected_title, candidate_title)
            if truncated and len(partial) >= 8 and candidate_title.startswith(partial):
                title_match = max(title_match, .9)
            artist_match = max(similar(expected_artist, candidate_artist), *(
                similar(expected_lead, normalized(part), prefix=True) for part in ARTIST_SEPARATOR.split(singer)
            ))
            if not title_match or (expected_artist and not artist_match):
                continue
            length = record.get("duration")
            delta = abs(length - duration) if duration > 0 and isinstance(length, (int, float)) and length > 0 else float("inf")
            close = delta <= 2
            strong = title_match == 1 and artist_match == 1
            if (not close and not strong) or (not expected_artist and title_match != 1):
                continue
            timed, plain = record.get("syncedLyrics"), record.get("plainLyrics")
            cues = parse_lrc(timed, duration) if close and isinstance(timed, str) else []
            if cues:
                result = {"status": "synced", "lines": cues}
            elif isinstance(plain, str) and plain.strip():
                result = {"status": "plain", "text": plain.strip()}
            elif close and strong and record.get("instrumental") is True:
                result = {"status": "instrumental"}
            else:
                continue
            rank = (bool(cues), result["status"] != "instrumental", close, title_match + artist_match, -delta)
            matches[record["id"]] = (rank, candidate_artist, result)
        if expected_artist and any(rank[:4] == (True, True, True, 2) for rank, _, _ in matches.values()):
            break
    if not matches:
        return {"status": "missing"}
    rank, singer, result = max(matches.values(), key=lambda match: match[0])
    if not expected_artist and any(other != singer and abs(other_rank[-1] - rank[-1]) <= 1
                                   for other_rank, other, _ in matches.values()):
        return {"status": "missing"}
    return result
