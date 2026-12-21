"""Short-lived, account-scoped playback rooms. Only the output streams audio."""
import asyncio
import json
import logging
import os
import secrets
import time
from contextlib import asynccontextmanager, suppress
from typing import Annotated, Literal

from anyio import CancelScope
from fastapi import HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError
from redis.asyncio import Redis
from redis.exceptions import RedisError, WatchError

from accounts import SITE_URL, database, optional_user

logger = logging.getLogger(__name__)
Track = Annotated[str, Field(pattern=r"^[a-z0-9_]{1,64}:[0-9]{1,19}$")]
Seconds = Annotated[float, Field(ge=0, le=604800)]
Volume = Annotated[float, Field(ge=0, le=1)]


class Message(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class State(Message):
    track: Track | None
    position: Seconds
    duration: Seconds
    playing: bool
    buffering: bool
    needsTap: bool = False
    volume: Volume
    muted: bool
    shuffle: bool
    repeat: bool
    next: Track | None


class Queue(Message):
    source: Literal["library", "playlist", "tracks"]
    channel: str = Field(default="", max_length=1024)
    query: str = Field(default="", max_length=512)
    sort: Literal["new", "old", "az", "long"] = "new"
    favOnly: bool = False
    tracks: list[Track] = Field(default_factory=list, max_length=512)


class Snapshot(Message):
    type: Literal["state"]
    state: State


class Control(Message):
    type: Literal["control"]
    action: Literal["play", "pause", "next", "previous", "shuffle", "repeat", "mute", "refresh"]


class Adjust(Message):
    type: Literal["seek", "volume"]
    value: Volume


class Select(Message):
    type: Literal["select", "queue"]
    track: Track
    queue: Queue | None = None


class Move(Message):
    type: Literal["move"]
    target: str = Field(max_length=64)


class Stopped(Message):
    type: Literal["stopped"]
    token: str = Field(max_length=32)
    state: State
    queue: Queue
    history: list[Track] = Field(max_length=32)
    queued: Track | None


incoming = TypeAdapter(Annotated[Snapshot | Control | Adjust | Select | Move | Stopped, Field(discriminator="type")])


def route(room, sender, event, now):
    """Update membership and route a message as one atomic operation per listener."""
    members = room.setdefault("members", {})
    previous = set(members)
    pending = room.get("pending")
    kind = event["type"]
    deliveries = []
    for key, member in list(members.items()):
        if member["seen"] < now - 90:
            del members[key]
    if kind == "join":
        if len(members) >= 12:
            return [(sender, {"type": "close"})]
        members[sender] = {"name": event["name"], "seen": now}
    elif kind == "leave":
        members.pop(sender, None)
    elif sender not in members:
        deliveries.append((sender, {"type": "close"}))
    elif kind == "heartbeat":
        members[sender]["seen"] = now

    owner = room.get("owner")
    if owner not in members:
        owner = room["owner"] = next(iter(members), None)
        room.pop("pending", None)
    if pending and (pending["to"] not in members or pending["until"] < now):
        room.pop("pending", None)

    handoff = None
    if sender in members and kind not in {"join", "leave", "heartbeat"}:
        if kind == "stopped":
            if sender == owner and pending and pending == room.get("pending") and event["token"] == pending["token"]:
                owner = room["owner"] = pending["to"]
                room.pop("pending")
                handoff = event
        elif kind == "move":
            target = event["target"]
            if target in members and target != owner and not room.get("pending"):
                token = secrets.token_hex(8)
                room["pending"] = {"to": target, "token": token, "until": now + 8}
                deliveries.append((owner, {"type": "stop", "token": token}))
        elif kind == "state":
            if sender == owner:
                deliveries.extend((key, event) for key in members if key != owner)
        elif owner and sender != owner and not room.get("pending"):
            deliveries.append((owner, event))

    if previous != set(members) or pending != room.get("pending"):
        presence = {
            "type": "devices", "owner": owner,
            "devices": [{"id": key, "name": item["name"]} for key, item in members.items()],
            "moving": room.get("pending", {}).get("to"),
        }
        for key in members:
            message = {**presence, "self": key}
            if handoff:
                message["handoff"] = handoff if key == owner else {"state": handoff["state"]}
            deliveries.append((key, message))
    return deliveries


class DeviceHub:
    def __init__(self, redis_url=None):
        self.rooms = {}
        self.clients = {}
        self.worker = secrets.token_hex(8)
        self.redis = Redis.from_url(redis_url, decode_responses=True, socket_connect_timeout=4) if redis_url else None

    def deliver(self, key, event):
        queue = self.clients.get(key)
        if queue is None:
            return
        if queue.full():
            # A stalled output must reconnect and get fresh state instead of replaying commands.
            while not queue.empty():
                queue.get_nowait()
            event = {"type": "close"}
        queue.put_nowait(event)

    async def listen(self, ready):
        async with self.redis.pubsub() as channel:
            await channel.subscribe("ttv:devices:" + self.worker)
            async for message in channel.listen():
                if message["type"] == "subscribe":
                    if ready.is_set():
                        for key in self.clients:
                            self.deliver(key, {"type": "close"})
                    ready.set()
                elif message["type"] == "message":
                    for key, event in json.loads(message["data"]):
                        self.deliver(key, event)

    @asynccontextmanager
    async def run(self):
        if not self.redis:
            yield
            return
        ready = asyncio.Event()

        async def subscribe():
            while True:
                try:
                    await self.listen(ready)
                except RedisError:
                    logger.warning("Device relay disconnected")
                    for key in self.clients:
                        self.deliver(key, {"type": "close"})
                    ready.clear()
                    await asyncio.sleep(2)

        task = asyncio.create_task(subscribe())
        self.ready = ready
        try:
            yield
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
            await self.redis.aclose()

    async def send(self, listener, sender, event):
        if not self.redis:
            room = self.rooms.setdefault(listener, {})
            for key, message in route(room, sender, event, time.time()):
                self.deliver(key, message)
            if not room["members"]:
                self.rooms.pop(listener, None)
            return

        # One subscriber per worker. Only workers with a peer in this room receive messages.
        await asyncio.wait_for(self.ready.wait(), 5)
        name = "ttv:room:" + listener
        async with self.redis.pipeline() as pipe:
            for _ in range(12):
                try:
                    await pipe.watch(name)
                    encoded = await pipe.get(name)
                    room = json.loads(encoded or "{}")
                    deliveries = route(room, sender, event, time.time())
                    groups = {}
                    for key, message in deliveries:
                        groups.setdefault(key.split(".")[0], []).append((key, message))
                    pipe.multi()
                    if not room["members"]:
                        pipe.delete(name)
                    elif (after := json.dumps(room)) != encoded:
                        pipe.set(name, after, ex=120)
                    for worker, batch in groups.items():
                        pipe.publish("ttv:devices:" + worker, json.dumps(batch))
                    await pipe.execute()
                    return
                except WatchError:
                    continue
        raise RedisError("Busy playback room")


async def authenticated(socket, listener):
    async with asynccontextmanager(database)(socket) as db:
        user = await optional_user(socket, db)
        return bool(user and str(user["id"]) == listener)


async def devices(socket: WebSocket):
    origin = socket.headers.get("origin")
    site = SITE_URL or str(socket.base_url).rstrip("/").replace("ws://", "http://").replace("wss://", "https://")
    listener = socket.query_params.get("listener")
    allowed = {site, os.getenv("ALTERNATE_SITE_URL", "").rstrip("/")}
    if not origin or origin not in allowed or not listener or not socket.app.state.db:
        await socket.close()
        return
    try:
        if not await authenticated(socket, listener):
            await socket.close()
            return
    except HTTPException:
        await socket.close()
        return
    await socket.accept()
    hub = socket.app.state.devices
    key = hub.worker + "." + secrets.token_hex(10)
    name = socket.query_params.get("name", "").strip()[:48] or "Browser"
    queue = hub.clients[key] = asyncio.Queue(maxsize=32)

    async def receive():
        budget, last = 40, time.monotonic()
        while True:
            message = await socket.receive()
            raw = message.get("text")
            if raw is None:
                return
            now = time.monotonic()
            budget = min(40, budget + (now - last) * 16) - 1
            last = now
            if len(raw) > 56000 or budget < 0:
                return
            event = incoming.validate_json(raw).model_dump()
            await hub.send(listener, key, event)

    async def transmit():
        while True:
            message = await queue.get()
            if message["type"] == "close":
                return
            await asyncio.wait_for(socket.send_json(message), 6)

    async def heartbeat():
        checked = time.monotonic()
        while True:
            await asyncio.sleep(30)
            if time.monotonic() - checked >= 120:
                if not await authenticated(socket, listener):
                    return
                checked = time.monotonic()
            await hub.send(listener, key, {"type": "heartbeat"})

    tasks = []
    try:
        await hub.send(listener, key, {"type": "join", "name": name})
        tasks = [asyncio.create_task(fn()) for fn in (receive, transmit, heartbeat)]
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    except (WebSocketDisconnect, ValidationError, RedisError, TimeoutError, HTTPException):
        pass
    finally:
        with CancelScope(shield=True):
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            hub.clients.pop(key, None)
            with suppress(RedisError, TimeoutError):
                await asyncio.wait_for(hub.send(listener, key, {"type": "leave"}), 5)
            with suppress(RuntimeError, WebSocketDisconnect):
                await socket.close()
