import asyncio
import io
import json
import os
import re
import time
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch
from uuid import uuid4

import httpx
import psycopg
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient
from PIL import Image
from pydantic import AnyHttpUrl
from psycopg.rows import dict_row
from starlette.websockets import WebSocketDisconnect
from telethon.tl.types import Channel, ChatInviteAlready

import accounts
import app
from library import OfficialMetadata
from scripts import collect
from scripts.sync_library import StoredObject, purge_deleted_media, sync_channels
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
        self.client = self.enterContext(TestClient(app.app, client=(self.prefix, 50000)))
        self.mail = []
        outbound = httpx.AsyncClient(transport=httpx.MockTransport(self.outbound))
        app.app.state.http = outbound
        self.addCleanup(self.client.portal.call, outbound.aclose)

    def clean_data(self):
        self.clean_channel(self.channel)
        for suffix in ("owner", "fan", "admin"):
            self.db.execute("delete from music.users where username = %s", (self.prefix + suffix,))

    def clean_channel(self, channel):
        self.db.execute("delete from music.channels where id = %s", (channel,))
        self.db.execute("delete from music.media_deletions where channel_id = %s", (channel,))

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

    def sign_up(self, suffix, **fields):
        self.client.cookies.clear()
        result = self.request("POST", "/api/account/signup", 201, {
            "username": (self.prefix + suffix).upper(), "password": PASSWORD, "password_confirmation": PASSWORD,
            "privacy_policy_version": accounts.PRIVACY_POLICY_VERSION, **fields,
        })
        self.assertIn("httponly", result.headers["set-cookie"].lower())
        self.assertIsNone(result.json()["email"])
        return result.json()["id"], self.client.cookies.get(accounts.COOKIE)

    def test_device_session(self):
        listener, token = self.sign_up("owner")
        url = f"/api/devices?listener={listener}"
        headers = {"origin": "http://testserver"}
        with patch("devices.SITE_URL", "http://testserver"):
            with self.client.websocket_connect(url, headers=headers) as socket:
                joined = socket.receive_json()
                self.assertEqual(joined["owner"], joined["self"])
            with self.assertRaises(WebSocketDisconnect), self.client.websocket_connect(
                f"/api/devices?listener={uuid4()}", headers=headers
            ):
                pass
            self.request("POST", "/api/account/logout", 200)
            self.as_user(token)
            with self.assertRaises(WebSocketDisconnect), self.client.websocket_connect(url, headers=headers):
                pass

    def as_user(self, token=None):
        self.client.cookies.clear()
        if token:
            self.client.cookies.set(accounts.COOKIE, token)

    def request(self, method, path, status, body=None, headers=HEADERS):
        result = self.client.request(method, path, json=body, headers=headers, follow_redirects=False)
        self.assertEqual(result.status_code, status, result.text[:500])
        return result

    def test_catalog_versions_respect_access_and_track_changes(self):
        owner, _ = self.sign_up("owner")
        gen = self.db.execute("""
            insert into music.channels (id, owner_id, status, visibility) values (%s,%s,'approved','private')
            returning generation
        """, (self.channel, owner)).fetchone()[0]
        self.db.execute("insert into music.imports(generation,title) values(%s,'Playlist')", (gen,))
        data = {"id": 8, "title": "First", "artist": "Artist", "duration": 12, "size": 20,
                "date": "2026-01-02", "ext": ".mp3", "cover": False}
        self.db.execute("insert into music.import_tracks(generation,id,data) values(%s,8,%s)",
                        (gen, json.dumps(data)))
        path = "/api/catalog"
        first = self.request("GET", path, 200)
        part = first.json()["parts"][self.channel]
        headers = {"If-None-Match": first.headers["etag"], "X-Catalog-Parts": part}
        with patch.object(app, "read_tracks", new_callable=AsyncMock) as read:
            self.assertEqual(self.request("GET", path, 304, headers=headers).content, b"")
            self.assertEqual(self.request("GET", path, 200).json()["tracks"][0]["title"], "First")
            self.db.execute("update music.channels set title='New name' where generation=%s", (gen,))
            delta = self.request("GET", path, 200, headers=headers).json()
            self.assertEqual(delta["unchanged"], [self.channel])
            self.assertEqual(delta["tracks"], [])
            read.assert_not_awaited()
        self.db.execute("""update music.import_tracks set data=jsonb_set(data,'{title}','"Second"')
                           where generation=%s""", (gen,))
        changed = self.request("GET", path, 200, headers=headers).json()
        self.assertEqual(changed["tracks"][0]["title"], "Second")
        self.as_user()
        guest = self.request("GET", path, 200, headers=headers)
        self.assertNotIn(self.channel, guest.text)
        self.assertNotIn(part, guest.text)
        self.assertIn("no-store", guest.headers["cache-control"])

    def test_alternate_origin_is_exact(self):
        with patch.dict(os.environ, {"ALTERNATE_SITE_URL": "https://player.example"}):
            for origin, status in [("https://player.example", 401), ("https://player.example.bad", 403)]:
                self.request("POST", "/api/account/activity", status, headers={**HEADERS, "Origin": origin})

    def test_signup_confirmation_optional_email_and_admin_access(self):
        body = {"username": self.prefix + "owner", "password": PASSWORD,
                "privacy_policy_version": accounts.PRIVACY_POLICY_VERSION}
        self.request("POST", "/api/account/signup", 422, body)
        mismatch = self.request("POST", "/api/account/signup", 422, {**body, "password_confirmation": "wrong-password"})
        self.assertIn("passwords do not match", mismatch.text)
        result = self.request("POST", "/api/account/signup", 201, {
            **body, "password_confirmation": PASSWORD, "email": "listener@example.com",
        }).json()
        self.assertTrue(result["verification_sent"])
        self.assertEqual(result["pending_email"], "listener@example.com")
        self.assertIsNone(result["email"])
        token = re.search(r"verify=([\w-]+)", self.mail[0]["text"])[1]
        self.request("POST", "/api/account/verify", 200, {"token": token})
        account = self.request("GET", "/api/account", 200).json()["user"]
        self.assertIsNone(account["pending_email"])
        self.assertEqual(account["email"], "listener@example.com")
        self.assertNotIn('href="#admin"', self.request("GET", "/", 200).text)
        self.assertIn('data-view="denied"', self.request("GET", "/admin", 403).text)
        self.as_user()
        self.assertIn('data-view="guest"', self.request("GET", "/admin", 200).text)
        self.request("GET", "/api/notifications", 401)

    def test_authentication_requires_current_privacy_policy(self):
        body = {"username": self.prefix + "owner", "password": PASSWORD}
        signup = {**body, "password_confirmation": PASSWORD}
        for path, fields in (("/api/account/signup", signup), ("/api/account/login", body)):
            for attempt in (fields, {**fields, "privacy_policy_version": "old-policy"}):
                result = self.request("POST", path, 422, attempt)
                self.assertIn("accept the current Privacy Policy", result.text)
                self.assertNotIn("set-cookie", result.headers)
        policy = self.request("GET", "/privacy", 200).text
        self.assertIn("Privacy Policy", policy)
        self.assertIn(accounts.PRIVACY_POLICY_VERSION, policy)
        self.sign_up("owner")
        self.as_user()
        self.request("POST", "/api/account/login", 200, {**body, "privacy_policy_version": accounts.PRIVACY_POLICY_VERSION})

    def test_admin_monitoring_check_and_channel_notifications(self):
        owner, owner_token = self.sign_up("owner")
        fan, fan_token = self.sign_up("fan")
        admin, admin_token = self.sign_up("admin")
        self.db.execute("update music.users set is_admin = true where id = %s", (admin,))
        self.as_user(owner_token)
        self.channel = self.request("POST", "/api/channels", 201, {"invite": "Test_channel_invite"}).json()["id"]
        check_path = f"/api/admin/channels/{self.channel}/check"
        self.request("POST", check_path, 403)
        self.as_user(admin_token)
        self.assertEqual(self.request("GET", "/admin", 200).headers["cache-control"], "no-store")
        self.assertEqual(self.request("POST", check_path, 202).json()["status"], "queued")
        entity = Mock(spec=Channel, title="Test channel", broadcast=True, photo=None)
        tg = AsyncMock(return_value=ChatInviteAlready(chat=entity))
        now = datetime.now(UTC)
        messages = [
            Mock(id=12, date=now + timedelta(minutes=1), file=Mock(duration=30, size=6, ext=".mp3", title="New track", performer="Artist"),
                 document=Mock(id=112, thumbs=[])),
            Mock(id=11, date=now - timedelta(days=1), file=Mock(duration=None, size=4, ext=".mp3", title="Old track", performer="Artist"),
                 document=Mock(id=111, thumbs=[])),
        ]

        async def list_messages(*args, offset_id, limit, **kwargs):
            for message in [item for item in messages if not offset_id or item.id < offset_id][:limit]:
                yield message

        tg.iter_messages = list_messages

        async def check_page():
            async with await psycopg.AsyncConnection.connect(TEST_DB, autocommit=True, row_factory=dict_row) as db:
                check = await collect.one(db, """
                    select c.id, c.telegram_invite, c.telegram_channel_id, ch.*
                    from music.channels c join music.channel_checks ch on c.id = ch.channel_id where c.id = %s
                    """, (self.channel,))
                await collect.check_channel_data(tg, db, check)

        with patch.object(collect, "CHECK_PAGE", 2):
            self.client.portal.call(check_page)
            self.assertEqual(self.request("POST", check_path, 202).json()["tracks"], 2)
            self.client.portal.call(check_page)
        check = self.request("GET", check_path, 200).json()
        self.assertEqual((check["status"], check["tracks"], check["seconds"], check["bytes"], check["missing_duration"]),
                         ("complete", 2, 30, 10, 1))
        self.assertEqual(self.db.execute("select telegram_invite from music.channels where id = %s",
                                         (self.channel,)).fetchone()[0], "Test_channel_invite")
        settings = {"owner_id": owner, "title": "Test channel", "status": "approved", "tier": "normal", "visibility": "private"}
        path = "/api/admin/channels/" + self.channel
        self.request("PATCH", path, 200, settings)
        self.request("PATCH", path, 200, settings)
        reader = "/api/notifications"
        self.as_user(owner_token)
        [approval] = self.request("GET", reader, 200).json()
        self.assertEqual((approval["track_id"], approval["unread"]), (0, True))
        invite = self.request("POST", f"/api/channels/{self.channel}/invite", 200).json()["token"]
        self.as_user(fan_token)
        self.request("POST", "/api/follows/invite", 200, {"token": invite})
        preference = f"/api/follows/{self.channel}/notifications"
        self.request("PUT", preference, 200, {"enabled": True})
        self.request("PUT", preference, 200, {"enabled": True})
        self.assertIn(self.channel, self.request("GET", "/api/account", 200).json()["notification_channels"])
        self.request("POST", "/api/account/activity", 200)
        self.request("POST", "/api/account/activity", 200)
        self.request("PUT", "/api/listening/sample", 200, {"started": 10, "seconds": 27, "days": {},
                     "tracks": {f"{self.channel}:12": {"title": "New track", "artist": "Artist", "seconds": 27, "plays": 1}}},
                     {**HEADERS, "X-TTV-Listener": fan})
        self.request("POST", reader + "/read", 200, [approval["id"]])
        generation = self.db.execute("select generation from music.channels where id = %s", (self.channel,)).fetchone()[0]
        self.db.execute("insert into music.imports (generation, title) values (%s, '')", (generation,))

        async def discover():
            async with await psycopg.AsyncConnection.connect(TEST_DB, autocommit=True, row_factory=dict_row) as db:
                await collect.discover_page(tg, db, Mock(), {"generation": generation}, entity,
                                            channel_prefix(self.channel, generation), asyncio.get_running_loop().time() + 10)

        self.client.portal.call(discover)
        self.client.portal.call(discover)
        [new_track] = self.request("GET", reader, 200).json()
        self.assertEqual((new_track["track_id"], new_track["unread"]), (12, True))
        self.request("POST", reader + "/read", 200, [new_track["id"]])
        self.assertFalse(self.request("GET", reader, 200).json()[0]["unread"])
        like = f"/api/likes/{self.channel}/12"
        self.request("PUT", f"/api/likes/{self.channel}/99", 404)
        self.assertEqual(self.request("PUT", like, 200).json()["like_count"], 1)
        self.assertEqual(self.request("PUT", like, 200).json()["like_count"], 1)
        self.as_user(owner_token)
        self.assertEqual(self.request("GET", "/api/account", 200).json()["total_followers"], 2)
        catalog = self.request("GET", "/api/catalog", 200).json()
        self.assertEqual(catalog["channels"][0]["follower_count"], 2)
        self.assertEqual(next(track for track in catalog["tracks"] if track["id"] == 12)["like_count"], 1)
        self.assertTrue(self.request("GET", reader, 200).json()[0]["unread"])
        self.as_user(fan_token)
        self.assertEqual(self.request("DELETE", like, 200).json()["like_count"], 0)
        self.request("DELETE", f"/api/follows/{self.channel}", 200)
        self.assertIsNone(self.request("DELETE", f"/api/follows/{self.channel}", 200).json()["follower_count"])
        self.assertEqual(self.request("GET", reader, 200).json(), [])
        self.as_user(admin_token)
        data = self.request("GET", "/api/admin", 200).json()
        fan_row = next(user for user in data["users"] if user["id"] == fan)
        self.assertEqual((fan_row["active_seconds"], fan_row["listening_seconds"]), (15, 27))
        row = next(item for item in data["channels"] if item["id"] == self.channel)
        self.assertEqual((row["tracks"], row["followers"], row["listening_seconds"]), (2, 1, 27))
        history_path = f"/api/admin/users/{fan}/listening"
        self.assertEqual(self.request("GET", history_path, 200).json()[0][1]["seconds"], 27)
        preflight = "/api/admin/channel-check"
        self.assertIsNone(self.request("GET", preflight, 200).json())
        self.request("POST", preflight, 202, {"invite": "ReadOnlyInvite"})
        self.request("POST", preflight, 409, {"id": "future_channel"})

        async def scan_external():
            async with await psycopg.AsyncConnection.connect(TEST_DB, autocommit=True, row_factory=dict_row) as db:
                check = await collect.one(db, """
                    select source_id as id, source_invite as telegram_invite, null as telegram_channel_id,
                        job_id, offset_id from music.channel_checks where external_owner = %s
                    """, (admin,))
                await collect.check_channel_data(tg, db, check)

        self.client.portal.call(scan_external)
        result = self.request("GET", preflight, 200).json()
        self.assertEqual((result["status"], result["tracks"], result["seconds"], result["bytes"]),
                         ("complete", 2, 30, 10))
        self.assertIsNone(result["channel_id"])
        self.assertIsNone(self.db.execute("select source_invite from music.channel_checks where external_owner = %s",
                                         (admin,)).fetchone()[0])
        self.request("POST", preflight, 202, {"id": "future_channel"})
        self.as_user(fan_token)
        self.request("GET", history_path, 403)
        self.request("GET", preflight, 403)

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
        credentials = {"password": PASSWORD, "privacy_policy_version": accounts.PRIVACY_POLICY_VERSION}
        self.request("POST", "/api/account/login", 401, {**credentials, "username": self.prefix + "owner"})
        self.request("POST", "/api/account/login", 200, {**credentials, "username": renamed})

    def test_weekly_top_excludes_old_plays_and_private_channels(self):
        owner, owner_token = self.sign_up("owner")
        other = self.channel + "_private"
        self.db.execute("insert into music.channels (id, owner_id, status, visibility) values (%s, %s, 'approved', 'public'), (%s, %s, 'approved', 'private')",
                        (self.channel, owner, other, owner))
        self.addCleanup(self.clean_channel, other)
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

    def test_invite_only_channel_visibility_and_sync_after_invite_is_cleared(self):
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
        self.request("PATCH", path, 400, {**settings, "owner_id": None})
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

        visibility_path = "/api/channels/" + self.channel
        self.as_user(fan_token)
        self.request("PATCH", visibility_path, 404, {"visibility": "public"})
        self.as_user(owner_token)
        self.request("PATCH", visibility_path, 200, {"visibility": "public"})
        self.as_user()
        public_catalog = self.request("GET", "/api/catalog", 200).text
        self.assertIn(self.channel, public_catalog)
        self.assertNotIn(invite, public_catalog)
        self.request("GET", media, 307)
        self.as_user(owner_token)
        self.request("PATCH", visibility_path, 200, {"visibility": "private"})
        self.as_user()
        self.assertNotIn(self.channel, self.request("GET", "/api/catalog", 200).text)
        self.request("GET", media, 404)

        self.as_user(admin_token)
        self.request("PATCH", path, 200, {**settings, "owner_id": fan})
        self.as_user(fan_token)
        self.assertIn(self.channel, self.request("GET", "/api/catalog", 200).text)
        self.request("GET", media, 307)
        self.as_user(owner_token)
        self.assertNotIn(self.channel, self.request("GET", "/api/catalog", 200).text)
        self.request("GET", media, 404)

    def test_private_follow_invite_grants_access_and_survives_owner_transfer(self):
        owner, owner_token = self.sign_up("owner")
        _, fan_token = self.sign_up("fan")
        admin, admin_token = self.sign_up("admin")
        self.db.execute("update music.users set is_admin = true where id = %s", (admin,))
        self.as_user(owner_token)
        self.channel = self.request("POST", "/api/channels", 201, {"invite": self.prefix}).json()["id"]
        self.as_user(admin_token)
        self.request("PATCH", f"/api/admin/channels/{self.channel}", 200, {
            "owner_id": owner, "status": "approved", "tier": "normal",
        })
        create = f"/api/channels/{self.channel}/invite"
        follow = f"/api/follows/{self.channel}"
        accept = "/api/follows/invite"
        media = f"/api/media/stream/10?channel={self.channel}"

        self.as_user(owner_token)
        first = self.request("POST", create, 200).json()
        invite = self.request("POST", create, 200).json()
        state = self.request("GET", "/api/account", 200)
        self.assertTrue(state.json()["channels"][0]["follow_invite_active"])
        self.assertNotIn(invite["token"], state.text)

        self.as_user()
        self.request("POST", accept, 401, invite)
        self.request("GET", media, 404)
        self.as_user(fan_token)
        self.request("POST", create, 404)
        self.request("PUT", follow, 404)
        self.request("POST", accept, 404, first)
        self.assertNotIn(self.channel, self.request("GET", "/api/catalog", 200).text)
        self.request("GET", media, 404)
        self.request("POST", accept, 403, invite, headers={})
        self.assertEqual(self.request("POST", accept, 200, invite).json(), {"id": self.channel})
        self.request("GET", media, 307)
        self.request("PUT", f"/api/favorites/{self.channel}/10", 200)
        self.request("PATCH", follow, 200, {"selected": False})
        self.request("POST", accept, 200, invite)
        catalog = self.request("GET", "/api/catalog", 200).json()
        self.assertEqual(catalog["follows"], [{"channel_id": self.channel, "selected": False}])
        self.assertEqual([track["channel"] for track in catalog["tracks"]], [self.channel])

        self.as_user(owner_token)
        self.request("DELETE", create, 200)
        self.as_user(fan_token)
        self.request("POST", accept, 404, invite)
        self.request("GET", media, 307)

        self.as_user(owner_token)
        before_transfer = self.request("POST", create, 200).json()
        self.as_user(admin_token)
        self.request("PATCH", f"/api/admin/channels/{self.channel}", 200, {
            "owner_id": admin, "status": "approved", "tier": "normal",
        })
        self.request("GET", media, 307)
        self.as_user(owner_token)
        self.request("POST", create, 404)
        self.request("POST", accept, 404, before_transfer)
        self.request("GET", media, 404)
        self.as_user(fan_token)
        self.request("GET", media, 307)
        self.assertEqual(self.request("GET", "/api/account", 200).json()["favorites"], [self.channel + ":10"])
        self.request("DELETE", follow, 200)
        self.request("GET", media, 404)

    def test_public_follow_invite_does_not_grant_private_access(self):
        owner, owner_token = self.sign_up("owner")
        _, fan_token = self.sign_up("fan")
        self.db.execute("insert into music.channels (id, owner_id, status) values (%s, %s, 'approved')", (self.channel, owner))
        self.as_user(owner_token)
        invite = self.request("POST", f"/api/channels/{self.channel}/invite", 200).json()
        self.as_user(fan_token)
        self.request("POST", "/api/follows/invite", 200, invite)
        self.assertEqual(self.request("GET", "/api/account", 200).json()["follows"], [
            {"channel_id": self.channel, "selected": True},
        ])
        media = f"/api/media/stream/10?channel={self.channel}"
        self.request("GET", media, 307)
        self.as_user(owner_token)
        self.request("PATCH", f"/api/channels/{self.channel}", 200, {"visibility": "private"})
        self.as_user(fan_token)
        self.request("GET", media, 404)
        self.request("POST", "/api/follows/invite", 404, invite)
        self.assertEqual(self.request("GET", "/api/account", 200).json()["follows"], [])

    def test_blacklist_is_account_scoped_and_removes_entries_individually(self):
        _, owner_token = self.sign_up("owner")
        _, fan_token = self.sign_up("fan")
        song = {"kind": "track", "key": self.channel + ":10", "label": "Song"}
        singer = {"kind": "artist", "key": "singer", "label": "Singer"}
        path = "/api/blacklist"
        self.as_user()
        self.request("PUT", path, 401, [song])
        self.as_user(owner_token)
        self.request("PUT", path, 200, [song])
        self.assertEqual(self.request("GET", "/api/account", 200).json()["blacklist"], [song])
        self.request("PUT", path, 200, [song, singer])
        self.assertEqual(self.request("GET", "/api/account", 200).json()["blacklist"], [singer, song])
        self.as_user(fan_token)
        self.request("DELETE", path, 200, singer)
        self.assertEqual(self.request("GET", "/api/account", 200).json()["blacklist"], [])
        self.as_user(owner_token)
        self.request("DELETE", path, 200, song)
        self.assertEqual(self.request("GET", "/api/account", 200).json()["blacklist"], [singer])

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
        self.request("POST", "/api/account/login", 200, {
            "username": self.prefix + "owner", "password": new_password,
            "privacy_policy_version": accounts.PRIVACY_POLICY_VERSION,
        })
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

    def test_progressive_discovery_and_priority(self):
        owner, owner_token = self.sign_up("owner")
        channel = self.db.execute("""
            insert into music.channels (id, owner_id, status, visibility) values (%s, %s, 'approved', 'private')
            returning generation
            """, (self.channel, owner)).fetchone()[0]
        prefix = channel_prefix(self.channel, channel)
        storage = Mock()
        storage.url.side_effect = lambda key: f"https://storage.example/music-test/{key}"
        storage.read_index.side_effect = ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")
        uploaded = {}
        storage.upload_bytes.side_effect = lambda key, data, *args: uploaded.update(
            {key: StoredObject(len(data), datetime.now(UTC))}
        )
        storage.list_objects.side_effect = lambda prefix: {key: value for key, value in uploaded.items() if key.startswith(prefix)}
        tg = Mock()
        entity = Mock(spec=Channel, title="Telegram title", broadcast=True, photo=Mock(photo_id=1))
        tg.get_entity = AsyncMock(return_value=entity)
        tg.download_profile_photo = AsyncMock(return_value=b"telegram-photo")
        messages = {id: Mock(id=id, date=datetime(2026, 12, 1, tzinfo=UTC)) for id in (8, 9, 10)}
        for id, message in messages.items():
            message.document.id = 100 + id
            message.document.thumbs = [Mock(w=200, h=200)]
            message.file.configure_mock(ext=".mp3", title=f"Track {id}", performer="Artist", size=5, duration=20,
                                        mime_type="audio/mpeg")

        async def list_messages(*args, **kwargs):
            for message in reversed(list(messages.values())):
                if not kwargs["offset_id"] or message.id < kwargs["offset_id"]:
                    yield message

        tg.iter_messages = list_messages
        tg.get_messages = AsyncMock(side_effect=lambda entity, ids: messages[ids])

        async def discover(seed=False):
            async with await psycopg.AsyncConnection.connect(TEST_DB, autocommit=True, row_factory=dict_row) as db:
                row = {"id": self.channel, "generation": channel}
                if seed:
                    await collect.seed_import(db, storage, row, prefix)
                await collect.discover_page(tg, db, storage, row, entity, prefix, asyncio.get_running_loop().time() + 10)

        async def transfer():
            async with await psycopg.AsyncConnection.connect(TEST_DB, autocommit=True, row_factory=dict_row) as db:
                return await collect.next_audio(tg, db, storage, {self.channel: entity})

        async def download(message, *, file, thumb, progress_callback):
            Path(file).write_bytes(b"audio")
            return file

        tg.download_media = AsyncMock(side_effect=download)
        with patch.object(collect, "download_telegram_media", AsyncMock(return_value=b"telegram-thumbnail")):
            self.client.portal.call(discover, True)
        tracks = self.request("GET", "/api/catalog", 200).json()["tracks"]
        self.assertEqual(len(tracks), 3)
        self.assertTrue(all(track["cover"] and not track["ready"] for track in tracks))
        with patch.object(collect, "SCAN_PAGE", 3):
            self.client.portal.call(discover)
            snapshot = self.db.execute("select scan_started, scan_before from music.imports where generation=%s",
                                       (channel,)).fetchone()
            self.assertEqual(snapshot, (None, 0))
            self.assertEqual(len(self.request("GET", "/api/catalog", 200).json()["tracks"]), 3)
        stream = f"/api/media/stream/8?channel={self.channel}"
        availability = f"/api/media/availability/8?channel={self.channel}"
        self.request("GET", stream, 409)
        self.as_user()
        self.request("POST", availability, 404)
        self.as_user(owner_token)
        self.request("POST", availability, 403, headers={})
        self.assertFalse(self.request("POST", availability, 200).json()["ready"])

        with patch("scripts.sync_library.read_embedded_cover", return_value=None):
            self.assertTrue(self.client.portal.call(transfer))
        tg.get_messages.assert_awaited_once_with(entity, ids=8)
        storage.upload_file.assert_called_once()
        self.assertIn("/tracks/8-108/audio/", storage.upload_file.call_args.args[0])
        self.assertTrue(self.request("GET", availability, 200).json()["ready"])
        self.assertIn("X-Amz-Signature", self.request("GET", stream, 307).headers["location"])
        photo = f"/api/media/avatar?channel={self.channel}"
        self.assertIn("/avatar/1.jpg?", self.request("GET", photo, 307).headers["location"])
        tracks = self.request("GET", "/api/catalog", 200).json()["tracks"]
        self.assertEqual({track["id"] for track in tracks if track["ready"]}, {8})

        async def enrich():
            async with await psycopg.AsyncConnection.connect(TEST_DB, autocommit=True, row_factory=dict_row) as db:
                await collect.enrich_tracks(db, storage)

        match = OfficialMetadata(title="Correct title", artist="Correct credit", recording_id=str(uuid4()),
                                 groups=(str(uuid4()),))
        with patch.object(collect, "store_metadata") as stores, \
                patch.object(collect, "find_recording", return_value=match) as lookup, \
                patch.object(collect, "recording_links", return_value={}) as links, \
                patch.object(collect, "front_cover", side_effect=[TimeoutError(), b"official"]) as artwork:
            self.client.portal.call(enrich)
            self.client.portal.call(discover)
            self.client.portal.call(enrich)
            artwork.assert_awaited_once()
            song = next(t for t in self.request("GET", "/api/catalog", 200).json()["tracks"] if t["id"] == 8)
            self.assertEqual((song["title"], song["artist"]), ("Correct title", "Correct credit"))
            self.assertTrue(song["cover"])
            self.assertNotIn("official", song)
            self.db.execute("""
                update music.import_tracks set data = data - 'metadata_retry_at'
                where generation = %s and id = 8
                """, (channel,))
            self.client.portal.call(enrich)
            self.client.portal.call(discover)
            self.client.portal.call(enrich)
            stores.assert_not_awaited()
            lookup.assert_awaited_once()
            self.assertEqual(artwork.await_count, 2)
            links.assert_awaited_once_with(unittest.mock.ANY, match.recording_id)
        cover = self.request("GET", f"/api/media/cover/8?channel={self.channel}", 307)
        self.assertIn(f"/tracks/8-108/official-{match.groups[0]}.jpg?", cover.headers["location"])
        raw = self.db.execute("select data from music.import_tracks where generation = %s and id = 8",
                              (channel,)).fetchone()[0]
        self.assertEqual((raw["title"], raw["artist"]), ("Track 8", "Artist"))
        self.assertTrue(raw["cover_url"].endswith("/cover.jpg"))

        # Simulate the original JSON written before the collector indexed tags.
        self.db.execute("""
            update music.import_tracks set data = data - 'genre' - 'release_year'
            where generation = %s and id = 8
            """, (channel,))

        async def index_tags():
            async with await psycopg.AsyncConnection.connect(TEST_DB, autocommit=True, row_factory=dict_row) as db:
                await collect.index_public_track(db, storage)

        with patch.object(collect, "stored_music_tags", return_value=("Rock", 1996)) as read_tags:
            self.client.portal.call(index_tags)
            read_tags.assert_not_called()
            self.db.execute("update music.channels set visibility = 'public' where id = %s", (self.channel,))
            self.client.portal.call(index_tags)
            self.client.portal.call(discover)
            self.client.portal.call(index_tags)
            read_tags.assert_called_once()
        song = next(t for t in self.request("GET", "/api/catalog", 200).json()["tracks"] if t["id"] == 8)
        self.assertEqual((song["genre"], song["release_year"]), ("Rock", 1996))

        # Old matches with a future retry date get a single public catalog backfill.
        async def add_link(client, track, existing):
            existing.platform_links = {"apple": AnyHttpUrl("https://music.apple.com/us/song/123")}
            return existing, False

        with patch.object(collect, "store_metadata", side_effect=add_link) as stores:
            self.client.portal.call(enrich)
            self.client.portal.call(discover)
            self.client.portal.call(enrich)
            stores.assert_awaited_once()
        song = next(t for t in self.request("GET", "/api/catalog", 200).json()["tracks"] if t["id"] == 8)
        self.assertEqual(song["credits_revision"], match.recording_id)
        self.assertEqual(song["platform_links"]["apple"], "https://music.apple.com/us/song/123")

        self.db.execute("update music.channels set status = 'rejected' where id = %s", (self.channel,))
        self.assertIsNone(self.db.execute("select 1 from music.imports where generation = %s", (channel,)).fetchone())
        self.request("GET", stream, 404)

    def test_profile_and_private_channel_avatars(self):
        owner, owner_token = self.sign_up("owner")
        generation = self.db.execute("""
            insert into music.channels (id, owner_id, status, visibility) values (%s, %s, 'approved', 'private')
            returning generation
            """, (self.channel, owner)).fetchone()[0]
        self.db.execute("""
            insert into music.imports (generation, title, photo_url) values (%s, 'Telegram title', %s)
            """, (generation, f"https://storage.example/music-test/{channel_prefix(self.channel, generation)}/avatar/t.jpg"))
        image = io.BytesIO()
        Image.new("RGB", (440, 220), "red").save(image, "PNG")
        data = image.getvalue()
        profile = "/api/account/avatar"
        edit = f"/api/channels/{self.channel}/avatar"
        channel = f"/api/media/avatar?channel={self.channel}"
        self.assertEqual(self.client.put(profile, content=b"invalid", headers=HEADERS).status_code, 422)
        self.assertEqual(self.client.put(profile, content=b"x" * (2 * 1024**2 + 1), headers=HEADERS).status_code, 413)
        self.assertEqual(self.client.put(profile, content=data, headers=HEADERS).status_code, 200)
        result = self.request("GET", profile, 200)
        self.assertEqual(Image.open(io.BytesIO(result.content)).size, (256, 256))
        self.assertTrue(self.request("GET", "/api/account", 200).json()["user"]["avatar_revision"])
        self.assertEqual(self.client.put(edit, content=data, headers=HEADERS).status_code, 200)
        self.assertEqual(self.request("GET", channel, 200).content, result.content)
        _, fan_token = self.sign_up("fan")
        self.as_user(fan_token)
        admin_channel = f"/api/admin/channels/{self.channel}/avatar"
        admin_user = f"/api/admin/users/{owner}/avatar"
        self.request("GET", admin_channel, 403)
        self.request("GET", admin_user, 403)
        self.assertEqual(self.client.put(edit, content=data, headers=HEADERS).status_code, 404)
        self.request("GET", channel, 404)
        admin, _ = self.sign_up("admin")
        self.db.execute("update music.users set is_admin = true where id = %s", (admin,))
        self.assertEqual(self.request("GET", admin_user, 200).content, result.content)
        self.assertEqual(self.request("GET", admin_channel, 200).content, result.content)
        self.as_user(owner_token)
        self.request("DELETE", edit, 200)
        self.assertIn("/avatar/t.jpg?", self.request("GET", channel, 307).headers["location"])
        self.request("DELETE", profile, 200)
        self.request("GET", profile, 404)

    def test_followers_are_public_except_for_private_playlists(self):
        owner, owner_token = self.sign_up("owner")
        _, fan_token = self.sign_up("fan")
        self.db.execute("""
            insert into music.channels (id, owner_id, status, telegram_invite_digest, telegram_channel_id)
            values (%s, %s, 'approved', sha256('invite'::bytea), 1234567890)
            """, (self.channel, owner))
        self.request("PUT", f"/api/follows/{self.channel}", 200)
        path = f"/api/channels/{self.channel}/followers"
        self.as_user()
        self.assertEqual(self.request("GET", path, 200).json(), {
            "followers": [{"username": self.prefix + "fan", "display_name": ""}], "next": None,
        })
        self.assertEqual(self.request("GET", path + "?after=" + self.prefix + "fan", 200).json()["followers"], [])
        self.db.execute("update music.channels set visibility = 'private' where id = %s", (self.channel,))
        self.request("GET", path, 404)
        self.as_user(fan_token)
        self.request("GET", path, 404)
        self.as_user(owner_token)
        self.assertEqual(self.request("GET", path, 200).json()["followers"], [])

    def test_collector_requires_scheduler_secret_and_skips_overlapping_ticks(self):
        path = "/api/internal/collect"
        with patch.dict(os.environ, {"CRON_SECRET": "test-secret", "SUPABASE_SYNC_DB_URL": TEST_DB}):
            self.request("GET", path, 404)
            self.request("GET", path, 404, headers={"Authorization": "Bearer wrong-secret"})
            self.db.execute("select pg_advisory_lock(%s)", (collect.LOCK,))
            try:
                result = self.request("GET", path, 200, headers={"Authorization": "Bearer test-secret"})
                self.assertEqual(result.json(), {"busy": True})
            finally:
                self.db.execute("select pg_advisory_unlock(%s)", (collect.LOCK,))
