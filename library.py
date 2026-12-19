from datetime import datetime

from pydantic import AnyHttpUrl, BaseModel, Field


class Track(BaseModel):
    id: int
    title: str
    artist: str
    duration: float
    size: int
    ext: str
    date: str
    genre: str | None = None
    release_year: int | None = None
    cover: bool


class ChannelTrack(Track):
    channel: str
    ready: bool = True
    cover_revision: str = ""
    credits_revision: str = ""
    platform_links: dict[str, AnyHttpUrl] | None = None
    like_count: int = 0


class OfficialMetadata(BaseModel):
    title: str
    artist: str
    recording_id: str
    groups: tuple[str, ...]
    album: str = ""
    deezer_cover: str = ""
    platform_links: dict[str, AnyHttpUrl] | None = None
    cover_url: AnyHttpUrl | None = None


class PublishedTrack(Track):
    audio_url: AnyHttpUrl | None = None
    cover_url: AnyHttpUrl | None = None
    cover_version: int = 0
    official: OfficialMetadata | None = None
    metadata_retry_at: datetime | None = None
    metadata_version: int = 0

    @classmethod
    def for_player(cls, data):
        track = cls.model_validate(data)
        if match := track.official:
            track.title, track.artist = match.title, match.artist
            if match.cover_url:
                track.cover_url, track.cover = match.cover_url, True
        return track


class Library(BaseModel):
    channel: str = Field(pattern=r"^[a-z0-9_]+$")
    channel_title: str
    tracks: dict[int, PublishedTrack]
    archive_url: AnyHttpUrl | None = None
    photo_url: AnyHttpUrl | None = None
