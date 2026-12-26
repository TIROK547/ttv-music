import os
from urllib.parse import quote, unquote

import boto3
from botocore.config import Config


# Existing buckets predate the rename. New installations set S3_PREFIX=tynx.
S3_PREFIX = os.getenv("S3_PREFIX") or "ttv-music"
if S3_PREFIX not in {"tynx", "ttv-music"}:
    raise ValueError("S3_PREFIX must be tynx or ttv-music")


def legacy_prefix(channel):
    return f"{S3_PREFIX}/{channel}"


def channel_prefix(channel, generation):
    return f"{legacy_prefix(channel)}/{generation}"


class PrivateMedia:
    def __init__(self):
        endpoint = os.environ["S3_ENDPOINT_URL"].rstrip("/")
        self.bucket = os.environ["S3_BUCKET"]
        self.base_url = f"{endpoint}/{self.bucket}/"
        # Explicit opt-in only. Public buckets do not require AWS credentials for playback.
        if os.getenv("S3_PUBLIC_READ") == "1":
            self.client = None
            return
        self.client = boto3.client(
            "s3", endpoint_url=endpoint,
            region_name=os.getenv("S3_REGION") or "ir",
            aws_access_key_id=os.environ["S3_ACCESS_KEY_ID"],
            aws_secret_access_key=os.environ["S3_SECRET_ACCESS_KEY"],
            config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
        )

    def signed(self, key, method="GET"):
        if self.client is None:
            return self.base_url + quote(key)
        return self.client.generate_presigned_url(
            "head_object" if method == "HEAD" else "get_object",
            Params={"Bucket": self.bucket, "Key": key}, ExpiresIn=300,
        )

    def key(self, url, prefix):
        base = self.base_url + quote(prefix) + "/"
        if not str(url).startswith(base):
            raise ValueError("Published media must be inside the channel's storage prefix")
        return unquote(str(url).removeprefix(self.base_url))
