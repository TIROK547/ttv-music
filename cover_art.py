from base64 import b64decode
from io import BytesIO

from mutagen import File, MutagenError
from mutagen.flac import Picture
from mutagen.id3 import PictureType
from PIL import Image, ImageOps

COVER_EDGE = 1024
MAX_IMAGE_PIXELS = 25_000_000


def thumbnail_edge(thumbnails) -> int:
    edges = (min(getattr(thumb, "w", 0), getattr(thumb, "h", 0)) for thumb in thumbnails or ())
    return max(edges, default=0)


def embedded_images(audio):
    tags = getattr(audio, "tags", None)
    if getattr(audio, "pictures", None):
        for picture in audio.pictures:
            yield picture.type == PictureType.COVER_FRONT, picture.data
    elif hasattr(tags, "getall"):
        for picture in tags.getall("APIC"):
            yield picture.type == PictureType.COVER_FRONT, picture.data
    elif tags:
        for picture in tags.get("covr", []):
            yield True, picture
        for encoded in tags.get("metadata_block_picture", []):
            try:
                picture = Picture(b64decode(encoded))
            except (MutagenError, ValueError):
                continue
            yield picture.type == PictureType.COVER_FRONT, picture.data


def read_embedded_cover(path, minimum_edge: int = 0) -> bytes | None:
    try:
        audio = File(path)
    except (MutagenError, OSError):
        return None

    return embedded_cover(audio, minimum_edge)


def embedded_cover(audio, minimum_edge: int) -> bytes | None:
    best = None
    rank = (False, 0)
    for is_front, data in embedded_images(audio):
        try:
            with Image.open(BytesIO(data)) as image:
                edge = min(image.size) * COVER_EDGE // max(COVER_EDGE, *image.size)
                key = (is_front, edge)
                if edge < minimum_edge or key <= rank or image.width * image.height > MAX_IMAGE_PIXELS:
                    continue
                image.load()
                if image.format == "JPEG" and max(image.size) <= COVER_EDGE and image.getexif().get(274, 1) == 1:
                    best = bytes(data)
                else:
                    cover = ImageOps.exif_transpose(image).convert("RGB")
                    cover.thumbnail((COVER_EDGE, COVER_EDGE), Image.Resampling.LANCZOS)
                    buffer = BytesIO()
                    cover.save(buffer, format="JPEG", quality=92)
                    best = buffer.getvalue()
                rank = key
        except (OSError, SyntaxError, ValueError, Image.DecompressionBombError):
            continue
    return best
