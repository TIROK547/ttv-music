"""Render only the public account-mode shell. Run with python -m scripts.build_frontend."""
import asyncio
import os
import re
import shutil
from pathlib import Path

# No production credentials are needed to render these pages.
os.environ["SUPABASE_DB_URL"] = "build-only"
from fastapi import Request

import app


async def build():
    origin = os.environ["BACKEND_ORIGIN"].rstrip("/")
    if not re.fullmatch(r"https://[a-z0-9.-]+", origin):
        raise ValueError("BACKEND_ORIGIN must be an HTTPS origin")
    output = Path("dist")
    output.mkdir(exist_ok=True)
    shutil.copytree("static", output / "static", dirs_exist_ok=True)
    shutil.copyfile("static/sw.js", output / "sw.js")
    request = Request({"type": "http", "query_string": b""})
    for name, response in (
        ("index.html", await app.landing_page(request)),
        ("listen.html", await app.index(request)),
        ("privacy.html", await app.privacy_page()),
        ("manifest.webmanifest", await app.web_manifest()),
    ):
        (output / name).write_bytes(response.body)
    (output / "_redirects").write_text(
        f"/api/*  {origin}/api/:splat  200!\n"
        f"/admin  {origin}/admin  200!\n"
        "/listen  /listen.html  200\n/privacy  /privacy.html  200\n"
    )
    (output / "_headers").write_text(
        "/static/*\n  Cache-Control: public, max-age=3600\n"
        "/sw.js\n  Cache-Control: no-cache\n"
        "/manifest.webmanifest\n  Content-Type: application/manifest+json\n"
        "/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: same-origin\n"
    )


if __name__ == "__main__":
    asyncio.run(build())
