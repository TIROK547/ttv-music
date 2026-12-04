import asyncio
import json
import os
import re
import time
import unittest
from unittest.mock import AsyncMock, Mock, patch
from uuid import uuid4

import httpx
import psycopg
from fastapi.testclient import TestClient
from telethon.tl.types import Channel, ChatInviteAlready

import accounts
import app
from scripts.sync_library import purge_deleted_media, sync_channels
from storage import channel_prefix

TEST_DB = os.getenv("TTV_TEST_DATABASE_URL")
HEADERS = {"X-TTV-Request": "1"}
PASSWORD = "test-password"


@unittest.skipUnless(TEST_DB, "Set TTV_TEST_DATABASE_URL to a disposable Postgres DB with the migration applied")
class AccountsTest(unittest.TestCase):
    def setUp(self):
        self.prefix = "test_" + uuid4().hex[:12]
        self.channel = self.prefix + "_channel"
        self.db = self.enterContext(psycopg.connect(TEST_DB, autocommit=True))
        self.addCleanup(self.clean_data)
        self.enterContext(patch.object(app, "DATABASE_URL", TEST_DB))
        self.enterContext(patch.multiple(accounts, RECOVERY=True, SITE_URL="http://testserver", MAIL_KEY="fake", MAIL_FROM="test@example.com"))
        self.enterContext(patch.dict(os.environ, {
            "S3_ENDPOINT_URL": "https://storage.example", "S3_BUCKET": "music-test",
            "S3_ACCESS_KEY_ID": "fake", "S3_SECRET_ACCESS_KEY": "fake",
        }))
        self.client = self.enterContext(TestClient(app.app))
        self.mail = []
        outbound = httpx.AsyncClient(transport=httpx.MockTransport(self.outbound))
        app.app.state.http = outbound
        self.addCleanup(self.client.portal.call, outbound.aclose)

    def clean_data(self):
        self.db.execute("delete from music.channels where id = %s", (self.channel,))
        self.db.execute("delete from music.media_deletions where channel_id = %s", (self.channel,))
        for suffix in ("owner", "fan", "admin"):
            self.db.execute("delete from music.users where username = %s", (self.prefix + suffix,))

    def outbound(self, request):
        if request.url.host == "api.resend.com":
            self.mail.append(json.loads(request.content))
            return httpx.Response(200, json={"id": "test-email"})
        if f"/{self.channel}/" in request.url.path and request.url.path.endswith("/index.json"):
            self.assertIn("X-Amz-Signature", request.url.params)
            if getattr(self, "legacy_only", False) and not request.url.path.endswith(f"/{self.channel}/index.json"):
                return httpx.Response(404)
            base = str(request.url.copy_with(query=None)).removesuffix("index.json")
            return httpx.Response(200, json={
                "channel": self.channel, "channel_title": "Fixture playlist", "archive_url": base + "archives/music.zip",
                "tracks": {"10": {"id": 10, "title": "Song", "artist": "Artist", "size": 20, "ext": ".mp3",
                                  "date": "2026-01-01", "duration": 30, "cover": True,
                                  "audio_url": base + "tracks/a.mp3", "cover_url": base + "tracks/a.jpg"}},
            })
        return httpx.Response(404)

    def sign_up(self, suffix):
        self.client.cookies.clear()
        result = self.request("POST", "/api/account/signup", 201, {"username": (self.prefix + suffix).upper(), "password": PASSWORD})
        self.assertIn("httponly", result.headers["set-cookie"].lower())
        self.assertIsNone(result.json()["email"])
        return result.json()["id"], self.client.cookies.get(accounts.COOKIE)

    def as_user(self, token=None):
        self.client.cookies.clear()
        if token:
            self.client.cookies.set(accounts.COOKIE, token)

    def request(self, method, path, status, body=None, headers=HEADERS):
        result = self.client.request(method, path, json=body, headers=headers, follow_redirects=False)
        self.assertEqual(result.status_code, status, result.text[:500])
        return result

    def test_change_username_keeps_account_and_requires_current_password(self):
        owner, owner_token = self.sign_up("owner")
        self.sign_up("fan")
        self.as_user(owner_token)
        path = "/api/account/username"
        renamed = self.prefix + "_renamed"
        self.request("PUT", path, 401, {"username": renamed, "password": "wrong-password"})
        self.request("PUT", path, 409, {"username": self.prefix + "fan", "password": PASSWORD})
        self.request("PUT", path, 200, {"username": renamed.upper(), "password": PASSWORD})
        self.addCleanup(self.db.execute, "delete from music.users where id = %s", (owner,))
        user = self.request("GET", "/api/account", 200).json()["user"]
        self.assertEqual((user["username"], user["id"]), (renamed, owner))
        self.as_user()
        self.request("POST", "/api/account/login", 401, {"username": self.prefix + "owner", "password": PASSWORD})
        self.request("POST", "/api/account/login", 200, {"username": renamed, "password": PASSWORD})

    def test_weekly_top_excludes_old_plays_and_private_channels(self):
        owner, owner_token = self.sign_up("owner")
        other = self.channel + "_private"
        self.db.execute("insert into music.channels (id, owner_id, status, visibility) values (%s, %s, 'approved', 'public'), (%s, %s, 'approved', 'private')",
                        (self.channel, owner, other, owner))
        self.addCleanup(self.db.execute, "delete from music.channels where id = %s", (other,))
        self.as_user(owner_token)
        listener = {**HEADERS, "X-TTV-Listener": owner}
        now = int(time.time() * 1000)
        day = now // 86400000
        ago = now - 8 * 86400000
        key = self.channel + ":10"
        private_key = other + ":10"

        def save(session, started, tracks):
            self.request("PUT", f"/api/listening/{session}", 200, {
                "started": started, "seconds": 1, "days": {},
                "tracks": {track: {"title": "Test", "artist": "", "seconds": 1, **data} for track, data in tracks.items()},
            }, listener)

        save("legacy_recent", now, {key: {"plays": 2}, private_key: {"plays": 10}})
        save("legacy_old", ago, {key: {"plays": 4, "last_played": ago}})
        save("crossed_boundary", ago, {key: {"plays": 5, "last_played": now, "plays_by_day": {str(day - 8): 3, str(day): 2}}})
        self.as_user()
        weekly = {item["key"]: item["plays"] for item in self.request("GET", "/api/top?period=week", 200).json()}
        all_time = {item["key"]: item["plays"] for item in self.request("GET", "/api/top", 200).json()}
        self.assertEqual(weekly[key], 4)
        self.assertEqual(all_time[key], 11)
        self.assertNotIn(private_key, weekly)

    def test_signed_legacy_bridge_only_serves_public_channels(self):
        self.legacy_only = True
        self.enterContext(patch.object(app, "LEGACY_BRIDGE_CHANNELS", {self.channel}))
        owner, owner_token = self.sign_up("owner")
        self.db.execute(
            "insert into music.channels (id, owner_id, status) values (%s, %s, 'approved')",
            (self.channel, owner),
        )
        self.as_user()
        self.assertEqual(len(self.request("GET", "/api/catalog", 200).json()["tracks"]), 1)
        route = f"/api/media/stream/10?channel={self.channel}"
        redirect = self.request("GET", route, 307)
        self.assertIn(f"/{self.channel}/tracks/a.mp3?", redirect.headers["location"])
        self.assertIn("X-Amz-Signature", redirect.headers["location"])
        self.db.execute("update music.channels set visibility = 'private' where id = %s", (self.channel,))
        self.request("GET", route, 404)
        self.as_user(owner_token)
        self.request("GET", route, 503)

    def test_invite_only_channel_stays_private_and_syncs_after_invite_is_cleared(self):
        owner, owner_token = self.sign_up("owner")
        fan, fan_token = self.sign_up("fan")
        admin, admin_token = self.sign_up("admin")
        self.db.execute("update music.users set is_admin = true where id = %s", (admin,))
        self.as_user(owner_token)
        invite = "CaseSensitive_" + uuid4().hex
        self.request("POST", "/api/channels", 422, {"id": self.channel, "invite": invite})
        self.channel = self.request("POST", "/api/channels", 201, {"invite": invite}).json()["id"]
        self.assertNotIn(invite, self.channel)
        self.request("POST", "/api/channels", 409, {"invite": invite})
        owner_state = self.request("GET", "/api/account", 200).json()
        self.assertEqual(owner_state["channels"][0]["status"], "pending")
        self.assertNotIn(invite, json.dumps(owner_state))
        self.assertEqual(owner_state["follows"], [{"channel_id": self.channel, "selected": True}])

        self.as_user(admin_token)
        row = next(item for item in self.request("GET", "/api/admin", 200).json()["channels"] if item["id"] == self.channel)
        self.assertEqual(row["telegram_invite"], invite)
        path = "/api/admin/channels/" + self.channel
        settings = {"owner_id": owner, "status": "approved", "tier": "normal", "visibility": "private"}
        self.request("PATCH", path, 400, {**settings, "visibility": "public"})
        self.request("PATCH", path, 400, {**settings, "owner_id": fan})
        self.request("PATCH", path, 200, settings)

        entity = Mock(spec=Channel, id=1_000_000 + int(uuid4().hex[:8], 16), title="Private playlist", broadcast=True)
        telegram = AsyncMock(is_user_authorized=AsyncMock(return_value=True))

        async def dialogs():
            yield Mock(entity=entity)

        telegram.iter_dialogs = dialogs

        async def run_sync():
            async with await psycopg.AsyncConnection.connect(TEST_DB, autocommit=True) as db:
                cursor = await db.execute("""
                    select id, false, generation, telegram_invite, telegram_channel_id
                    from music.channels where id = %s
                    """, (self.channel,))
                return await sync_channels(telegram, Mock(), await cursor.fetchall(), db=db)

        with patch("scripts.sync_library.sync_library", new_callable=AsyncMock) as publish:
            telegram.return_value = object()
            self.assertEqual(asyncio.run(run_sync()), [self.channel])
            publish.assert_not_awaited()
            telegram.return_value = ChatInviteAlready(chat=entity)
            self.assertEqual(asyncio.run(run_sync()), [])
            self.assertEqual(telegram.await_args.args[0].hash, invite)
            self.assertIs(publish.await_args.kwargs["entity"], entity)
            telegram.reset_mock()
            self.assertEqual(asyncio.run(run_sync()), [])
            telegram.assert_not_awaited()
            self.assertIs(publish.await_args.kwargs["entity"], entity)

        self.as_user(admin_token)
        self.assertNotIn(invite, self.request("GET", "/api/admin", 200).text)
        self.as_user(owner_token)
        self.request("POST", "/api/channels", 409, {"invite": invite})
        self.request("PATCH", "/api/channels/" + self.channel, 404, {"visibility": "public"})
        media = f"/api/media/stream/10?channel={self.channel}"
        self.request("GET", media, 307)
        catalog = self.request("GET", "/api/catalog", 200).json()
        self.assertEqual(catalog["channels"][0]["title"], "Private playlist")
        self.assertTrue(catalog["channels"][0]["invite_only"])
        self.assertNotIn(invite, json.dumps(catalog))
        for token in (None, fan_token, admin_token):
            self.as_user(token)
            self.assertNotIn(self.channel, self.request("GET", "/api/catalog", 200).text)
            self.request("GET", media, 404)

    def test_privacy_tracking_recovery_and_deletion(self):
        owner, owner_token = self.sign_up("owner")
        _, fan_token = self.sign_up("fan")
        admin, admin_token = self.sign_up("admin")
        self.db.execute("update music.users set is_admin = true where id = %s", (admin,))
        self.as_user(owner_token)
        self.request("POST", "/api/channels", 403, {"id": self.channel}, headers={})
        self.request("POST", "/api/channels", 201, {"id": self.channel})
        self.request("GET", "/api/admin", 403)
        self.assertNotIn(self.channel, [row["id"] for row in self.request("GET", "/api/catalog", 200).json()["channels"]])
        self.as_user(admin_token)
        channel_path = "/api/admin/channels/" + self.channel
        settings = {"owner_id": owner, "status": "approved", "tier": "normal", "visibility": "public"}
        self.request("PATCH", channel_path, 200, settings)
        self.request("POST", channel_path, 409, settings)
        self.as_user(fan_token)
        follow_path = "/api/follows/" + self.channel
        self.request("PUT", follow_path, 200)
        self.request("PATCH", follow_path, 200, {"selected": False})
        self.assertEqual(self.request("GET", "/api/account", 200).json()["follows"], [{"channel_id": self.channel, "selected": False}])
        self.request("PUT", f"/api/favorites/{self.channel}/10", 200)
        self.as_user()
        public = self.request("GET", "/api/catalog", 200).json()["tracks"]
        self.assertEqual([track["title"] for track in public if track["channel"] == self.channel], ["Song"])
        suffix = "?channel=" + self.channel
        media = "/api/media/stream/10" + suffix
        archive = "/api/media/download-all" + suffix
        self.assertIn("X-Amz-Signature", self.request("HEAD", media, 307).headers["location"])
        self.request("GET", archive, 404)
        self.as_user(admin_token)
        self.request("PATCH", channel_path, 200, {**settings, "tier": "featured"})
        self.request("GET", archive, 307)
        self.as_user(owner_token)
        self.request("PATCH", "/api/channels/" + self.channel, 200, {"visibility": "private"})
        self.request("PUT", follow_path, 200)
        self.request("GET", media, 307)
        self.request("GET", archive, 307)
        self.request("GET", "/api/stream/10" + suffix, 404)
        for token in (None, fan_token, admin_token):
            self.as_user(token)
            catalog = self.request("GET", "/api/catalog", 200).json()
            self.assertNotIn(self.channel, [row["id"] for row in catalog["channels"]])
            self.assertNotIn(self.channel, [track["channel"] for track in catalog["tracks"]])
            for path in (media, archive, "/api/media/cover/10" + suffix,
                         "/api/media/download/10" + suffix, "/api/media/lyrics/10" + suffix,
                         "/api/media/share-qr/10" + suffix):
                self.request("GET", path, 404)
        self.as_user(fan_token)
        self.request("PUT", follow_path, 404)
        fan_state = self.request("GET", "/api/account", 200).json()
        self.assertEqual((fan_state["follows"], fan_state["favorites"]), ([], []))

        self.as_user(owner_token)
        activity = {"started": 1700000000000, "seconds": 12, "days": {"2026-1-1": 12}, "tracks": {}}
        listener = {**HEADERS, "X-TTV-Listener": owner}
        self.request("PUT", "/api/listening/test_activity", 200, activity, listener)
        self.request("PUT", "/api/listening/test_activity", 200, {**activity, "seconds": 6}, listener)
        self.assertEqual(self.request("GET", "/api/listening", 200).json()[0][1]["seconds"], 12)
        self.as_user(fan_token)
        self.request("PUT", "/api/listening/test_activity", 409, activity, listener)
        self.assertEqual(self.request("GET", "/api/listening", 200).json(), [])

        self.as_user(owner_token)
        self.request("PUT", "/api/account/email", 200, {"email": "test@example.com", "password": PASSWORD})
        verify = re.search(r"verify=([\w-]+)", self.mail[-1]["text"])[1]
        self.assertIsNone(self.request("GET", "/api/account", 200).json()["user"]["email"])
        self.as_user()
        self.request("POST", "/api/account/verify", 200, {"token": verify})
        self.request("POST", "/api/account/verify", 400, {"token": verify})
        self.request("POST", "/api/account/forgot", 200, {"username": self.prefix + "owner"})
        reset = re.search(r"reset=([\w-]+)", self.mail[-1]["text"])[1]
        new_password = "new-test-password"
        self.request("POST", "/api/account/reset", 200, {"token": reset, "password": new_password})
        self.as_user(owner_token)
        self.assertIsNone(self.request("GET", "/api/account", 200).json()["user"])
        self.request("POST", "/api/account/login", 200, {"username": self.prefix + "owner", "password": new_password})
        self.request("DELETE", "/api/account", 200, {"password": new_password})
        self.assertIsNone(self.request("GET", "/api/account", 200).json()["user"])
        self.request("GET", media, 404)
        self.assertIsNone(self.db.execute("select 1 from music.listening where user_id = %s", (owner,)).fetchone())
        generation = self.db.execute("select generation from music.media_deletions where channel_id = %s", (self.channel,)).fetchone()[0]
        prefix = channel_prefix(self.channel, generation) + "/"
        fake_storage = Mock()
        fake_storage.list_objects.return_value = {prefix + "index.json": None}

        async def purge():
            async with await psycopg.AsyncConnection.connect(TEST_DB, autocommit=True) as db:
                return await purge_deleted_media(db, fake_storage)

        self.assertEqual(self.client.portal.call(purge), [])
        fake_storage.list_objects.assert_called_once_with(prefix)
        fake_storage.delete_objects.assert_called_once_with([prefix + "index.json"])
        self.assertIsNone(self.db.execute("select 1 from music.media_deletions where generation = %s", (generation,)).fetchone())
