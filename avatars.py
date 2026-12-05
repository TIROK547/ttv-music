import asyncio
import io

from fastapi import HTTPException, Response
from PIL import Image, ImageOps, UnidentifiedImageError

MAX_UPLOAD = 2 * 1024 * 1024
MAX_PIXELS = 12_000_000


def normalize_avatar(data):
    with Image.open(io.BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as image:
        if image.width * image.height > MAX_PIXELS:
            raise ValueError("Image dimensions are too large")
        image = ImageOps.exif_transpose(image)
        image = ImageOps.fit(image.convert("RGB"), (256, 256))
        output = io.BytesIO()
        image.save(output, "JPEG", quality=85, optimize=True)
        return output.getvalue()


async def read_avatar(request):
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_UPLOAD:
            raise HTTPException(413, "Choose an image under 2 MB.")
        data.extend(chunk)
    try:
        return await asyncio.to_thread(normalize_avatar, data)
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError, SyntaxError) as error:
        raise HTTPException(422, "Choose a valid JPEG, PNG, or WebP image up to 12 megapixels.") from error


def avatar_response(data, method="GET"):
    return Response(
        data if method == "GET" else b"",
        media_type="image/jpeg",
        headers={"Content-Length": str(len(data)), "X-Content-Type-Options": "nosniff"},
    )
