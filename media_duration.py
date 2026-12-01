import math

from mutagen import File
from mutagen import MutagenError


def read_duration(path) -> float:
    try:
        audio = File(path)
        duration = getattr(getattr(audio, "info", None), "length", 0)
    except (MutagenError, OSError):
        return 0
    return duration if math.isfinite(duration) and duration > 0 else 0
