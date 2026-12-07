from pydantic import AnyHttpUrl, BaseModel, Field


class Track(BaseModel):
    id: int
    title: str
    artist: str
    duration: float
    size: int
    ext: str
    date: str
    cover: bool


class ChannelTrack(Track):
    channel: str
    ready: bool = True
    cover_revision: str = ""
    like_count: int = 0


class PublishedTrack(Track):
    audio_url: AnyHttpUrl | None = None
    cover_url: AnyHttpUrl | None = None
    cover_version: int = 0


class Library(BaseModel):
    channel: str = Field(pattern=r"^[a-z0-9_]+$")
    channel_title: str
    tracks: dict[int, PublishedTrack]
    archive_url: AnyHttpUrl | None = None
    photo_url: AnyHttpUrl | None = None
