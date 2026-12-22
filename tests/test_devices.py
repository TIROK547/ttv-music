import unittest
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from devices import DeviceHub, devices, route


class PlaybackTest(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.state.db = True
        app.state.devices = DeviceHub()
        app.websocket("/api/devices")(devices)
        self.client = self.enterContext(TestClient(app))
        self.enterContext(patch("devices.SITE_URL", "https://music.example"))
        self.auth = self.enterContext(patch("devices.authenticated", new_callable=AsyncMock, return_value=True))

    def connect(self, name, listener="test", origin="https://music.example"):
        return self.enterContext(self.client.websocket_connect(
            f"/api/devices?listener={listener}&name={name}", headers={"origin": origin}
        ))

    @patch.dict("os.environ", {"TYNX_SITE_URL": "https://tynx.ir/"})
    def test_tynx_and_legacy_origins(self):
        for origin in ("https://tynx.ir", "https://music.example"):
            self.assertIn("self", self.connect("player", origin=origin).receive_json())
        with self.assertRaises(WebSocketDisconnect):
            self.connect("other", origin="https://tynx.ir.example")

    def test_requires_origin_and_session(self):
        with self.assertRaises(WebSocketDisconnect):
            self.connect("other", origin="https://other.example")
        self.auth.assert_not_called()
        self.auth.return_value = False
        with self.assertRaises(WebSocketDisconnect):
            self.connect("other")

    def test_isolation_and_handoff(self):
        laptop = self.connect("Laptop")
        first = laptop.receive_json()
        self.assertEqual(first["owner"], first["self"])
        other = self.connect("Other", "other")
        self.assertEqual(len(other.receive_json()["devices"]), 1)
        phone = self.connect("Phone")
        second = phone.receive_json()
        self.assertEqual(laptop.receive_json()["devices"], second["devices"])
        self.assertEqual(second["owner"], first["self"])

        volume = {"type": "volume", "value": .5}
        phone.send_json(volume)
        self.assertEqual(laptop.receive_json(), volume)
        state = {"track": "demo:10", "position": 9.5, "duration": 100, "playing": True, "buffering": False,
                 "volume": .5, "muted": False, "shuffle": False, "repeat": False, "next": "demo:11", "needsTap": False}
        phone.send_json({"type": "state", "state": state})
        laptop.send_json({"type": "state", "state": state})
        self.assertEqual(phone.receive_json()["state"], state)
        phone.send_json({"type": "move", "target": second["self"]})
        stop = laptop.receive_json()
        self.assertEqual(stop["type"], "stop")
        self.assertEqual(laptop.receive_json()["moving"], second["self"])
        self.assertEqual(phone.receive_json()["owner"], first["self"])

        ack = {"type": "stopped", "token": stop["token"], "state": state,
               "queue": {"source": "library"}, "history": [], "queued": None}
        laptop.send_json({**ack, "token": "expired"})
        laptop.send_json(ack)
        self.assertEqual(phone.receive_json()["handoff"]["state"], state)
        self.assertEqual(laptop.receive_json()["owner"], second["self"])
        laptop.send_json({"type": "control", "action": "pause"})
        self.assertEqual(phone.receive_json()["action"], "pause")

    def test_invalid_message_and_disconnect_release_room(self):
        laptop = self.connect("Laptop")
        laptop.receive_json()
        phone = self.connect("Phone")
        second = phone.receive_json()
        laptop.receive_json()
        laptop.send_json({"type": "volume", "value": 20})
        with self.assertRaises(WebSocketDisconnect):
            laptop.receive_json()
        self.assertEqual(phone.receive_json()["owner"], second["self"])

    def test_concurrent_moves_and_stale_acknowledgement(self):
        room = {}
        for name in ("a", "b", "c"):
            route(room, name, {"type": "join", "name": name}, 0)
        route(room, "b", {"type": "move", "target": "b"}, 1)
        old = room["pending"]["token"]
        route(room, "c", {"type": "move", "target": "c"}, 2)
        self.assertEqual(room["pending"]["to"], "b")
        route(room, "a", {"type": "stopped", "token": old}, 11)
        self.assertEqual(room["owner"], "a")
        self.assertNotIn("pending", room)
        route(room, "b", {"type": "move", "target": "b"}, 12)
        route(room, "b", {"type": "leave"}, 13)
        self.assertNotIn("pending", room)
        self.assertEqual(room["owner"], "a")
