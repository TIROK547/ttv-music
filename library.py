from pydantic import AnyHttpUrl, BaseModel


class Track(BaseModel):
    id: int
    title: str
    artist: str
    duration: float
    size: int
    ext: str
    date: str
    cover: bool


class PublishedTrack(Track):
    audio_url: AnyHttpUrl
    cover_url: AnyHttpUrl | None = None


class Library(BaseModel):
    channel: str
    channel_title: str
    tracks: dict[int, PublishedTrack]
    archive_url: AnyHttpUrl
