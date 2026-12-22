import asyncio
import hashlib
import hmac
import json
import logging
import os
import secrets
from typing import Annotated, Literal
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from psycopg import AsyncConnection, OperationalError
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb
from psycopg_pool import PoolTimeout
from pydantic import BaseModel, EmailStr, Field, StringConstraints, model_validator

from avatars import avatar_response, read_avatar

COOKIE = "ttv_session"
SESSION_SECONDS = 30 * 86400
PRIVACY_POLICY_VERSION = "2026-12-19"
SITE_URL = os.getenv("SITE_URL", "").rstrip("/")
MAIL_KEY = os.getenv("RESEND_API_KEY", "")
MAIL_FROM = os.getenv("RECOVERY_FROM", "")
RECOVERY = bool(SITE_URL and MAIL_KEY and MAIL_FROM)
logger = logging.getLogger(__name__)

Username = Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, pattern=r"^[a-zA-Z0-9_]{3,32}$")]
Password = Annotated[str, StringConstraints(min_length=8, max_length=128)]
ChannelId = Annotated[str, StringConstraints(pattern=r"^[a-z0-9_]{1,64}$")]
Visibility = Literal["public", "private"]
DisplayName = Annotated[str, StringConstraints(strip_whitespace=True, max_length=60)]
Token = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{43}$")]
TelegramInvite = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,100}$")]
PositiveId = Annotated[int, Field(gt=0, le=2**63 - 1)]
INVITE_ONLY = "(telegram_invite_digest is not null)"
CHANNEL_ACCESS = """
    c.status = 'approved' and (c.visibility = 'public' or c.owner_id = %s or exists (
        select 1 from music.follows f where f.channel_id = c.id and f.user_id = %s and f.invited
    ))
    """
BlacklistText = Annotated[str, StringConstraints(min_length=1, max_length=500, pattern=r"^[^\x00]+$")]


class UsernameInput(BaseModel):
    username: Username


class PasswordInput(BaseModel):
    password: Password


class Credentials(UsernameInput, PasswordInput):
    pass


class Login(Credentials):
    privacy_policy_version: Annotated[str, Field(max_length=32)] | None = None


class Signup(Login):
    password_confirmation: Password
    email: EmailStr | None = None


class NewPassword(PasswordInput):
    new_password: Password


class TokenInput(BaseModel):
    token: Token


class ResetPassword(TokenInput, PasswordInput):
    pass


class RecoveryEmail(PasswordInput):
    email: EmailStr | None


class ProfileInput(BaseModel):
    display_name: DisplayName


class ChannelRequest(BaseModel):
    id: ChannelId | None = None
    invite: TelegramInvite | None = None

    @model_validator(mode="after")
    def one_channel_source(self):
        if (self.id is None) == (self.invite is None):
            raise ValueError("Provide one channel username or invite.")
        return self


class ChannelVisibility(BaseModel):
    visibility: Visibility


class ChannelEdit(BaseModel):
    visibility: Visibility | None = None
    owner_id: UUID | None = None
    title: Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)] = ""
    status: Literal["pending", "approved", "rejected"]
    tier: Literal["normal", "featured"]


class Selection(BaseModel):
    selected: bool


class NotificationPreference(BaseModel):
    enabled: bool


class BlacklistKey(BaseModel):
    kind: Literal["track", "artist"]
    key: BlacklistText


class BlacklistEntry(BlacklistKey):
    label: BlacklistText


class Listening(BaseModel):
    started: Annotated[int, Field(ge=0, le=4_102_444_800_000)]
    seconds: Annotated[float, Field(gt=0, le=31_536_000)]
    days: dict[Annotated[str, StringConstraints(pattern=r"^\d{4}-\d{1,2}-\d{1,2}$")],
               Annotated[float, Field(ge=0, le=31_536_000)]] = Field(max_length=366)
    tracks: dict[Annotated[str, StringConstraints(pattern=r"^[a-z0-9_]{1,64}:[0-9]{1,19}$")],
                 "ListenedTrack"] = Field(max_length=1000)


class ListenedTrack(BaseModel):
    title: Annotated[str, StringConstraints(max_length=300)]
    artist: Annotated[str, StringConstraints(max_length=300)]
    seconds: Annotated[float, Field(ge=0, le=31_536_000)]
    plays: Annotated[int, Field(ge=0, le=10_000_000)]
    last_played: Annotated[int, Field(ge=0, le=4_102_444_800_000)] = 0
    plays_by_day: dict[Annotated[str, StringConstraints(pattern=r"^[0-9]{1,6}$")],
                       Annotated[int, Field(ge=0, le=10_000_000)]] = Field(default_factory=dict, max_length=366)


async def database(request: Request):
    pool = request.app.state.db
    if pool is None:
        raise HTTPException(503, "Accounts are not configured.")
    try:
        async with pool.connection() as db:
            yield db
    except (OperationalError, PoolTimeout) as error:
        raise HTTPException(503, "The account database is unavailable. Try again later.") from error


DB = Annotated[AsyncConnection, Depends(database, scope="function")]


async def one(db, query, params=()):
    return await (await db.execute(query, params)).fetchone()


async def rows(db, query, params=()):
    return await (await db.execute(query, params)).fetchall()


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


async def optional_user(request, db):
    token = request.cookies.get(COOKIE, "")
    if not token or len(token) != 43:
        return None
    return await one(db, """
        select u.id, u.username, u.password_hash, u.display_name, u.email, u.pending_email,
            u.is_admin, u.created_at, u.avatar_revision
        from music.users u join music.sessions s on s.user_id = u.id
        where s.token_hash = %s and s.expires_at > now()
        """, (digest(token),))


async def require_user(request: Request, db: DB):
    user = await optional_user(request, db)
    if not user:
        raise HTTPException(401, "Sign in to continue.")
    listener = request.headers.get("x-ttv-listener")
    if listener and listener != str(user["id"]):
        raise HTTPException(409, "The signed-in listener changed. Reload and try again.")
    return user


User = Annotated[dict, Depends(require_user, scope="function")]


def require_admin(user: User):
    if not user["is_admin"]:
        raise HTTPException(403, "Administrator access is required.")
    return user


Admin = Annotated[dict, Depends(require_admin, scope="function")]


def site_origins(primary: str) -> set[str]:
    return {primary} | {
        url.rstrip("/") for key in ("ALTERNATE_SITE_URL", "TYNX_SITE_URL")
        if (url := os.getenv(key))
    }


def frontend_url(request: Request) -> str:
    # Only use a configured frontend for links containing recovery tokens.
    primary = SITE_URL or str(request.base_url).rstrip("/")
    tynx = os.getenv("TYNX_SITE_URL", "").rstrip("/")
    source = request.headers.get("origin") or request.headers.get("x-tynx-site")
    return tynx if tynx and source == tynx else primary


def same_origin(request: Request):
    if request.method in {"GET", "HEAD"}:
        return
    origin = request.headers.get("origin")
    allowed = site_origins(SITE_URL or str(request.base_url).rstrip("/"))
    if (request.headers.get("x-ttv-request") != "1"
            or request.headers.get("sec-fetch-site") not in {None, "same-origin"}
            or (origin and origin not in allowed)):
        raise HTTPException(403, "This action must come from the music site.")


api = APIRouter(prefix="/api", dependencies=[Depends(same_origin)])


def scrypt(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=2**16, r=8, p=2, maxmem=96 * 1024**2).hex()


password_slots = asyncio.Semaphore(2)


async def password_hash(password, salt=None):
    if salt is None:
        salt = secrets.token_hex(16)
    async with password_slots:
        hashed = await asyncio.to_thread(scrypt, password, bytes.fromhex(salt))
    return salt + ":" + hashed


async def valid_password(password, user):
    expected = user["password_hash"] if user else "0" * 32 + ":" + "0" * 128
    return hmac.compare_digest(await password_hash(password, expected.split(":")[0]), expected)


async def limit(request, db, action, maximum, subject=None):
    peer = request.client.host if request.client else "unknown"
    if os.getenv("VERCEL") == "1":
        peer = request.headers.get("x-vercel-forwarded-for", peer).split(",")[0].strip()
    elif os.getenv("RAILWAY_SERVICE_ID"):
        # Auth limits use only Railway's own remote-address header.
        peer = request.headers.get("x-real-ip", peer)
    keys = [(f"{action}:ip:{digest(peer)}", maximum)]
    if subject:
        keys.append((f"{action}:user:{digest(str(subject))}", max(3, maximum // 2)))
    for key, cap in keys:
        result = await one(db, """
            insert into music.auth_limits as l (key, attempts, expires_at)
            values (%s, 1, now() + interval '15 minutes')
            on conflict (key) do update set attempts = case when l.expires_at <= now() then 1
                else least(l.attempts + 1, %s) end,
                expires_at = case when l.expires_at <= now() then excluded.expires_at else l.expires_at end
            returning attempts
            """, (key, cap + 1))
        if result["attempts"] > cap:
            raise HTTPException(429, "Too many attempts. Try again in 15 minutes.")


def profile(user):
    return {key: user[key] for key in ("id", "username", "display_name", "email", "pending_email",
                                      "is_admin", "created_at", "avatar_revision")}


async def follow_state(db, user_id):
    return await rows(db, "select channel_id, selected from music.follows where user_id = %s order by channel_id", (user_id,))


async def new_session(db, request, response, user_id, expected_hash):
    token = secrets.token_urlsafe(32)
    issued = await one(db, """
        insert into music.sessions (token_hash, user_id, expires_at)
        select %s, id, now() + %s * interval '1 second' from music.users
        where id = %s and password_hash = %s for share returning user_id
        """, (digest(token), SESSION_SECONDS, user_id, expected_hash))
    if not issued:
        raise HTTPException(401, "Sign in with your current password.")
    response.set_cookie(COOKIE, token, max_age=SESSION_SECONDS, httponly=True, samesite="lax",
                        secure=request.url.scheme == "https" or SITE_URL.startswith("https://") or os.getenv("VERCEL") == "1")


def require_privacy_acceptance(body: Login):
    if body.privacy_policy_version != PRIVACY_POLICY_VERSION:
        raise HTTPException(422, "Read and accept the current Privacy Policy to continue.")


@api.post("/account/signup", status_code=201)
async def signup(body: Signup, request: Request, response: Response, db: DB):
    require_privacy_acceptance(body)
    if body.password != body.password_confirmation:
        raise HTTPException(422, "The passwords do not match.")
    await limit(request, db, "signup", 10)
    hashed = await password_hash(body.password)
    async with db.transaction():
        user = await one(db, """
            insert into music.users (username, password_hash, pending_email) values (%s, %s, %s)
            on conflict (username) do nothing returning *
            """, (body.username, hashed, body.email))
        if not user:
            raise HTTPException(409, "That username is already taken.")
        await new_session(db, request, response, user["id"], hashed)
    result = profile(user)
    if body.email and RECOVERY:
        token = await create_email_link(db, user, body.email, "verify")
        if token:
            try:
                await deliver_email(request.app.state.http, body.email, "verify", token, frontend_url(request))
                result["verification_sent"] = True
            except HTTPException:
                result["verification_sent"] = False
    return result


@api.post("/account/login")
async def login(body: Login, request: Request, response: Response, db: DB):
    require_privacy_acceptance(body)
    await limit(request, db, "login", 20, body.username)
    user = await one(db, "select * from music.users where username = %s", (body.username,))
    if not await valid_password(body.password, user):
        raise HTTPException(401, "The username or password is incorrect.")
    await new_session(db, request, response, user["id"], user["password_hash"])
    return profile(user)


@api.post("/account/logout")
async def logout(request: Request, response: Response, db: DB):
    user = await optional_user(request, db)
    if user and request.headers.get("x-ttv-listener") not in (None, str(user["id"])):
        raise HTTPException(409, "The signed-in listener changed. Reload and try again.")
    await db.execute("delete from music.sessions where token_hash = %s", (digest(request.cookies.get(COOKIE, "")),))
    response.delete_cookie(COOKIE, httponly=True, samesite="lax")
    return {"ok": True}


@api.get("/account")
async def account(request: Request, db: DB):
    user = await optional_user(request, db)
    if not user:
        return {"user": None}
    user_id = user["id"]
    channels = await rows(db, f"""
        select c.id, c.title, c.status, c.visibility, c.tier, c.avatar_revision, {INVITE_ONLY} as invite_only,
            c.follow_invite_hash is not null as follow_invite_active,
            case when c.status = 'approved' then (
                select count(*) from music.follows f where f.channel_id = c.id
            ) else 0 end as follower_count
        from music.channels c where c.owner_id = %s order by c.id
        """, (user_id,))
    return {
        "user": profile(user),
        "follows": await follow_state(db, user_id),
        "notification_channels": [row["channel_id"] for row in await rows(db, """
            select channel_id from music.follows where user_id = %s and notify_since is not null
            """, (user_id,))],
        "favorites": [r["key"] for r in await rows(db, """
            select channel_id || ':' || track_id as key from music.favorites where user_id = %s
            """, (user_id,))],
        "blacklist": await rows(db, """
            select kind, key, label from music.blacklist where user_id = %s order by kind, label, key
            """, (user_id,)),
        "channels": channels,
        "total_followers": sum(channel["follower_count"] for channel in channels),
    }


@api.patch("/account/profile")
async def edit_profile(body: ProfileInput, user: User, db: DB):
    await db.execute("update music.users set display_name = %s where id = %s", (body.display_name, user["id"]))
    return {"ok": True}


@api.api_route("/account/avatar", methods=["GET", "HEAD"])
async def profile_avatar(request: Request, user: User, db: DB):
    return await user_avatar(request, db, user["id"])


async def user_avatar(request, db, user_id):
    row = await one(db, "select avatar_image from music.users where id = %s", (user_id,))
    if not row or row["avatar_image"] is None:
        raise HTTPException(404, "No profile photo.")
    return avatar_response(row["avatar_image"], request.method)


@api.api_route("/admin/users/{user_id}/avatar", methods=["GET", "HEAD"])
async def admin_user_avatar(request: Request, user_id: UUID, _admin: Admin, db: DB):
    return await user_avatar(request, db, user_id)


@api.api_route("/account/avatar", methods=["PUT", "DELETE"])
async def set_profile_avatar(request: Request, user: User, db: DB):
    await limit(request, db, "avatar", 20, user["id"])
    image = await read_avatar(request) if request.method == "PUT" else None
    await db.execute("update music.users set avatar_image = %s where id = %s", (image, user["id"]))
    return {"ok": True}


async def check_password(request, db, user, password):
    await limit(request, db, "settings", 30, user["id"])
    if not await valid_password(password, user):
        raise HTTPException(401, "The current password is incorrect.")


@api.put("/account/username")
async def change_username(body: Credentials, request: Request, user: User, db: DB):
    await check_password(request, db, user, body.password)
    try:
        updated = await one(db, """
            update music.users set username = %s where id = %s and password_hash = %s returning id
            """, (body.username, user["id"], user["password_hash"]))
    except UniqueViolation as error:
        raise HTTPException(409, "That username is already taken.") from error
    if not updated:
        raise HTTPException(401, "Sign in with your current password.")
    return {"ok": True}


async def revoke_credentials(db, user_id):
    await db.execute("delete from music.sessions where user_id = %s", (user_id,))
    await db.execute("delete from music.email_links where user_id = %s", (user_id,))


@api.put("/account/password")
async def change_password(body: NewPassword, request: Request, response: Response, user: User, db: DB):
    await check_password(request, db, user, body.password)
    hashed = await password_hash(body.new_password)
    async with db.transaction():
        updated = await one(db, """
            update music.users set password_hash = %s where id = %s and password_hash = %s returning id
            """, (hashed, user["id"], user["password_hash"]))
        if not updated:
            raise HTTPException(401, "Sign in with your current password.")
        await revoke_credentials(db, user["id"])
        await new_session(db, request, response, user["id"], hashed)
    return {"ok": True}


@api.delete("/account")
async def delete_account(body: PasswordInput, request: Request, response: Response, user: User, db: DB):
    await check_password(request, db, user, body.password)
    deleted = await one(db, "delete from music.users where id = %s and password_hash = %s returning id",
                        (user["id"], user["password_hash"]))
    if not deleted:
        raise HTTPException(401, "Sign in with your current password.")
    response.delete_cookie(COOKIE, httponly=True, samesite="lax")
    return {"ok": True}


async def create_email_link(db, user, email, purpose):
    token = secrets.token_urlsafe(32)
    async with db.transaction():
        current = await one(db, "select * from music.users where id = %s and password_hash = %s for update",
                            (user["id"], user["password_hash"]))
        if not current or (purpose == "reset" and current["email"] != email):
            return None
        if purpose == "verify":
            await db.execute("update music.users set pending_email = %s where id = %s", (email, user["id"]))
        await db.execute("""
            insert into music.email_links (token_hash, user_id, purpose, email, expires_at)
            values (%s, %s, %s, %s, now() + interval '30 minutes')
            on conflict (user_id, purpose) do update set token_hash = excluded.token_hash,
                email = excluded.email, expires_at = excluded.expires_at
            """, (digest(token), user["id"], purpose, email))
    return token


async def deliver_email(client, email, purpose, token, site_url):
    label = "Verify your recovery email" if purpose == "verify" else "Reset your password"
    try:
        response = await client.post("https://api.resend.com/emails", headers={
            "Authorization": f"Bearer {MAIL_KEY}",
        }, json={
            "from": MAIL_FROM, "to": [email], "subject": f"{label} · tynx",
            "text": f"{label}: {site_url}/#account?{purpose}={token}\n\nThis link expires in 30 minutes.",
        })
        response.raise_for_status()
    except httpx.HTTPError as error:
        logger.warning("Recovery delivery failed: %s", type(error).__name__)
        if purpose == "verify":
            raise HTTPException(503, "Could not send the email. Try again later.") from error


@api.put("/account/email")
async def recovery_email(body: RecoveryEmail, request: Request, user: User, db: DB):
    await check_password(request, db, user, body.password)
    if body.email is not None:
        if not RECOVERY:
            if not await one(db, """
                update music.users set pending_email = %s where id = %s and password_hash = %s returning id
                """, (body.email, user["id"], user["password_hash"])):
                raise HTTPException(401, "Sign in with your current password.")
            return {"ok": True, "verification_sent": False}
        await limit(request, db, "email", 8, user["id"])
        token = await create_email_link(db, user, body.email, "verify")
        if not token:
            raise HTTPException(401, "Sign in with your current password.")
        await deliver_email(request.app.state.http, body.email, "verify", token, frontend_url(request))
    else:
        async with db.transaction():
            updated = await one(db, """
                update music.users set email = null, pending_email = null
                where id = %s and password_hash = %s returning id
                """, (user["id"], user["password_hash"]))
            if not updated:
                raise HTTPException(401, "Sign in with your current password.")
            await db.execute("delete from music.email_links where user_id = %s", (user["id"],))
    return {"ok": True, "verification_sent": body.email is not None}


@api.post("/account/forgot")
async def forgot(body: UsernameInput, request: Request, background: BackgroundTasks, db: DB):
    if not RECOVERY:
        raise HTTPException(503, "Email recovery is not configured.")
    await limit(request, db, "forgot", 8, body.username)
    user = await one(db, "select * from music.users where username = %s", (body.username,))
    if user and user["email"]:
        token = await create_email_link(db, user, user["email"], "reset")
        if token:
            background.add_task(deliver_email, request.app.state.http, user["email"], "reset", token, frontend_url(request))
    return {"ok": True}


async def use_link(db, token, purpose):
    token_hash = digest(token)
    query = """select * from music.email_links where token_hash = %s and purpose = %s and expires_at > now()"""
    link = await one(db, query, (token_hash, purpose))
    if link:
        await one(db, "select id from music.users where id = %s for update", (link["user_id"],))
        link = await one(db, query, (token_hash, purpose))
    if not link:
        raise HTTPException(400, "This link has expired or already been used.")
    return link


@api.post("/account/verify")
async def verify(body: TokenInput, db: DB):
    async with db.transaction():
        link = await use_link(db, body.token, "verify")
        await db.execute("update music.users set email = %s, pending_email = null where id = %s",
                         (link["email"], link["user_id"]))
        await db.execute("delete from music.email_links where user_id = %s", (link["user_id"],))
    return {"ok": True}


@api.post("/account/reset")
async def reset(body: ResetPassword, request: Request, db: DB):
    await limit(request, db, "reset", 15)
    async with db.transaction():
        link = await use_link(db, body.token, "reset")
        hashed = await password_hash(body.password)
        await db.execute("update music.users set password_hash = %s where id = %s", (hashed, link["user_id"]))
        await revoke_credentials(db, link["user_id"])
    return {"ok": True}


@api.post("/channels", status_code=201)
async def request_channel(body: ChannelRequest, user: User, db: DB):
    # A finished request can be removed by its owner before requesting again.
    async with db.transaction():
        channel = body.id or f"private_{uuid4().hex}"
        added = await one(db, """
            insert into music.channels (id, owner_id, requested_by, visibility, telegram_invite, telegram_invite_digest)
            values (%s, %s, %s, %s, %s, %s)
            on conflict do nothing returning id
            """, (channel, user["id"], user["id"], "private" if body.invite else "public",
                  body.invite, bytes.fromhex(digest(body.invite)) if body.invite else None))
        if added and body.invite:
            await db.execute("insert into music.follows (user_id, channel_id) values (%s, %s)", (user["id"], channel))
    if not added:
        raise HTTPException(409, "This channel is already on the site or has been requested.")
    return added


@api.patch("/channels/{channel}")
async def set_visibility(channel: ChannelId, body: ChannelVisibility, user: User, db: DB):
    updated = await one(db, """
        update music.channels set visibility = %s where id = %s and owner_id = %s and status = 'approved'
        returning id
        """, (body.visibility, channel, user["id"]))
    if not updated:
        raise HTTPException(404, "Approved channel not found.")
    return updated


@api.api_route("/channels/{channel}/avatar", methods=["PUT", "DELETE"])
async def set_channel_avatar(channel: ChannelId, request: Request, user: User, db: DB):
    where = "where id = %s and owner_id = %s and status = 'approved'"
    params = (channel, user["id"])
    if not await one(db, "select id from music.channels " + where, params):
        raise HTTPException(404, "Approved channel not found.")
    await limit(request, db, "avatar", 20, user["id"])
    image = await read_avatar(request) if request.method == "PUT" else None
    if not await one(db, "update music.channels set avatar_image = %s " + where + " returning id", (image, *params)):
        raise HTTPException(404, "Approved channel not found.")
    return {"ok": True}


@api.delete("/channels/{channel}")
async def delete_channel(channel: ChannelId, user: User, db: DB):
    await db.execute("delete from music.channels where id = %s and owner_id = %s", (channel, user["id"]))
    return {"ok": True}


@api.api_route("/channels/{channel}/invite", methods=["POST", "DELETE"])
async def set_follow_invite(channel: ChannelId, request: Request, user: User, db: DB):
    token = secrets.token_urlsafe(32) if request.method == "POST" else None
    if not await one(db, """
        update music.channels set follow_invite_hash = %s where id = %s and status = 'approved'
        and (owner_id = %s or (owner_id is null and %s)) returning id
        """, (bytes.fromhex(digest(token)) if token else None, channel, user["id"], user["is_admin"])):
        raise HTTPException(404, "Approved channel not found.")
    return {"token": token}


async def lock_visible_channel(db, user_id, channel):
    if not await one(db, f"""
        select c.id from music.channels c where c.id = %s and {CHANNEL_ACCESS} for share
        """, (channel, user_id, user_id)):
        raise HTTPException(404, "Channel not found.")


async def follower_count(db, channel):
    return (await one(db, "select count(*) as count from music.follows where channel_id = %s", (channel,)))["count"]


@api.get("/channels/{channel}/followers")
async def channel_followers(channel: ChannelId, request: Request, db: DB, after: Username | None = None):
    user = await optional_user(request, db)
    followers = await rows(db, """
        select f.username, f.display_name
        from music.channels c
        left join lateral (
            select u.username, u.display_name
            from music.follows f join music.users u on u.id = f.user_id
            where f.channel_id = c.id and u.username > %s
            order by u.username limit 51
        ) f on true
        where c.id = %s and c.status = 'approved' and (c.visibility = 'public' or c.owner_id = %s)
        order by f.username
        """, (after or "", channel, user["id"] if user else None))
    if not followers:
        raise HTTPException(404, "Follower list unavailable.")
    if followers[0]["username"] is None:
        return {"followers": [], "next": None}
    return {"followers": followers[:50], "next": followers[49]["username"] if len(followers) > 50 else None}


@api.post("/follows/invite")
async def follow_invite(body: TokenInput, user: User, db: DB):
    async with db.transaction():
        channel = await one(db, """
            select id, visibility = 'private' and owner_id is distinct from %s as grant_access
            from music.channels where follow_invite_hash = %s and status = 'approved' for share
            """, (user["id"], bytes.fromhex(digest(body.token))))
        if not channel:
            raise HTTPException(404, "This invite link is no longer valid.")
        await db.execute("""
            insert into music.follows as f (user_id, channel_id, invited) values (%s, %s, %s)
            on conflict (user_id, channel_id) do update set invited = true where excluded.invited and not f.invited
            """, (user["id"], channel["id"], channel["grant_access"]))
    return {"id": channel["id"]}


@api.put("/follows/{channel}")
async def follow(channel: ChannelId, user: User, db: DB):
    async with db.transaction():
        await lock_visible_channel(db, user["id"], channel)
        await db.execute("insert into music.follows (user_id, channel_id) values (%s, %s) on conflict do nothing",
                         (user["id"], channel))
    return {"ok": True, "follower_count": await follower_count(db, channel)}


@api.patch("/follows/{channel}")
async def select_channel(channel: ChannelId, body: Selection, user: User, db: DB):
    if not await one(db, """
        update music.follows set selected = %s where user_id = %s and channel_id = %s returning channel_id
        """, (body.selected, user["id"], channel)):
        raise HTTPException(404, "You are no longer following this channel.")
    return {"ok": True}


@api.delete("/follows/{channel}")
async def unfollow(channel: ChannelId, user: User, db: DB):
    user_id = user["id"]
    async with db.transaction():
        visible = await one(db, f"""
            select c.id from music.channels c where c.id = %s and {CHANNEL_ACCESS} for share
            """, (channel, user_id, user_id))
        await db.execute("delete from music.follows where user_id = %s and channel_id = %s", (user_id, channel))
        return {"ok": True, "follower_count": await follower_count(db, channel) if visible else None}


@api.put("/follows/{channel}/notifications")
async def follow_notifications(channel: ChannelId, body: NotificationPreference, user: User, db: DB):
    async with db.transaction():
        await lock_visible_channel(db, user["id"], channel)
        if not await one(db, """
            update music.follows set notify_since = case when %s then coalesce(notify_since, clock_timestamp()) end
            where user_id = %s and channel_id = %s returning channel_id
            """, (body.enabled, user["id"], channel)):
            raise HTTPException(404, "Follow this channel to receive notifications.")
    return {"ok": True}


@api.get("/notifications")
async def notifications(user: User, db: DB):
    user_id = user["id"]
    return await rows(db, f"""
        select n.id, n.channel_id, n.track_id, n.title, n.created_at, n.read_at is null as unread
        from music.notifications n join music.channels c on c.id = n.channel_id
        where n.user_id = %s and (n.track_id = 0 or (n.generation = c.generation and {CHANNEL_ACCESS}))
        order by n.id desc limit 100
        """, (user_id, user_id, user_id))


@api.post("/notifications/read")
async def read_notifications(ids: Annotated[list[PositiveId], Field(min_length=1, max_length=100)], user: User, db: DB):
    await db.execute("""
        update music.notifications set read_at = now() where user_id = %s and id = any(%s) and read_at is null
        """, (user["id"], ids))
    return {"ok": True}


async def like_count(db, channel, track):
    return (await one(db, """
        select count(*) as count from music.favorites where channel_id = %s and track_id = %s
        """, (channel, track)))["count"]


@api.put("/favorites/{channel}/{track}")
@api.put("/likes/{channel}/{track}")
async def favorite(channel: ChannelId, track: PositiveId, user: User, db: DB):
    async with db.transaction():
        await lock_visible_channel(db, user["id"], channel)
        available = await one(db, """
            select i.generation is null or t.id is not null as available
            from music.channels c left join music.imports i using (generation)
            left join music.import_tracks t on t.generation = i.generation and t.id = %s
            where c.id = %s
            """, (track, channel))
        if not available["available"]:
            raise HTTPException(404, "Track not found.")
        await db.execute("""
            insert into music.favorites (user_id, channel_id, track_id) values (%s, %s, %s) on conflict do nothing
            """, (user["id"], channel, track))
        return {"ok": True, "like_count": await like_count(db, channel, track)}


@api.delete("/favorites/{channel}/{track}")
@api.delete("/likes/{channel}/{track}")
async def unfavorite(channel: ChannelId, track: PositiveId, user: User, db: DB):
    async with db.transaction():
        await lock_visible_channel(db, user["id"], channel)
        await db.execute("delete from music.favorites where user_id = %s and channel_id = %s and track_id = %s",
                         (user["id"], channel, track))
        return {"ok": True, "like_count": await like_count(db, channel, track)}


@api.put("/blacklist")
async def add_to_blacklist(body: Annotated[list[BlacklistEntry], Field(min_length=1, max_length=2)], user: User, db: DB):
    async with db.transaction(), db.cursor() as cursor:
        await cursor.executemany("""
            insert into music.blacklist (user_id, kind, key, label) values (%s, %s, %s, %s) on conflict do nothing
            """, [(user["id"], entry.kind, entry.key, entry.label) for entry in sorted(body, key=lambda e: (e.kind, e.key))])
    return {"ok": True}


@api.delete("/blacklist")
async def remove_from_blacklist(body: BlacklistKey, user: User, db: DB):
    await db.execute("delete from music.blacklist where user_id = %s and kind = %s and key = %s",
                     (user["id"], body.kind, body.key))
    return {"ok": True}


@api.get("/top")
async def top_played(response: Response, db: DB, period: Literal["all", "week"] = "all"):
    response.headers["Cache-Control"] = "private, max-age=60"
    if period == "week":
        date_filter = """
            cross join (select floor(extract(epoch from now()) / 86400)::int as utc_day) bounds
            cross join lateral (
                select coalesce(sum(d.plays::bigint), 0) as recorded,
                       coalesce(sum(d.plays::bigint) filter (where d.day::int between bounds.utc_day - 6 and bounds.utc_day), 0) as recent
                from jsonb_each_text(t.value->'plays_by_day') as d(day, plays)
            ) counts
            where greatest(l.started, coalesce((t.value->>'last_played')::bigint, 0)) >= (bounds.utc_day - 6)::bigint * 86400000
            """
        # Older sessions have only a total. Use the undated portion when the whole session is in range.
        plays = """least((t.value->>'plays')::bigint, counts.recent + case
            when l.started >= (bounds.utc_day - 6)::bigint * 86400000 and l.started < (bounds.utc_day + 1)::bigint * 86400000
            then greatest(0, (t.value->>'plays')::bigint - counts.recorded) else 0 end)"""
    else:
        date_filter = ""
        plays = "(t.value->>'plays')::bigint"
    return await rows(db, f"""
        select t.key as key, sum({plays})::bigint as plays
        from music.listening l
        cross join lateral jsonb_each(l.activity->'tracks') t(key, value)
        join music.channels c on c.id = split_part(t.key, ':', 1) and c.status = 'approved' and c.visibility = 'public'
        {date_filter}
        group by t.key having sum({plays}) > 0
        order by plays desc, t.key limit 30
        """)


@api.get("/listening")
async def listening_history(user: User, db: DB):
    return await user_listening_history(db, user["id"])


async def user_listening_history(db, user_id):
    history = await rows(db, """
        select session_id, activity from music.listening where user_id = %s order by started desc, session_id limit 200
        """, (user_id,))
    return [[row["session_id"], row["activity"]] for row in history]


@api.post("/account/activity")
async def record_activity(user: User, db: DB):
    await db.execute("""
        update music.users set active_seconds = active_seconds + 15, last_active_at = statement_timestamp()
        where id = %s and (last_active_at is null or last_active_at <= statement_timestamp() - interval '15 seconds')
        """, (user["id"],))
    return {"ok": True}


@api.put("/listening/{session_id}")
async def save_listening(session_id: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,80}$")],
                         body: Listening, request: Request, user: User, db: DB):
    if request.headers.get("x-ttv-listener") != str(user["id"]):
        raise HTTPException(409, "The signed-in listener changed.")
    data = body.model_dump()
    if len(json.dumps(data, ensure_ascii=False).encode()) > 262144:
        raise HTTPException(413, "This listening session is too large.")
    await db.execute("""
        insert into music.listening as l (user_id, session_id, started, seconds, activity)
        values (%s, %s, %s, %s, %s) on conflict (user_id, session_id) do update
        set seconds = excluded.seconds, activity = excluded.activity where excluded.seconds > l.seconds
        """, (user["id"], session_id, body.started, body.seconds, Jsonb(data)))
    return {"ok": True}


@api.get("/admin")
async def admin_data(_admin: Admin, db: DB):
    return {
        "users": await rows(db, """
            select u.id, u.username, u.display_name, u.is_admin, u.created_at, u.active_seconds, u.last_active_at,
                u.avatar_revision,
                l.seconds as listening_seconds, l.sessions,
                (select count(*) from music.channels c where c.owner_id = u.id) as channels,
                (select count(*) from music.follows f join music.channels c on c.id = f.channel_id
                    where c.owner_id = u.id and c.status = 'approved') as followers,
                (select count(*) from music.follows f where f.user_id = u.id) as follows,
                (select count(*) from music.favorites f where f.user_id = u.id) as likes
            from music.users u
            cross join lateral (
                select coalesce(sum(seconds), 0) as seconds, count(*) as sessions
                from music.listening where user_id = u.id
            ) l
            order by u.username
            """),
        "channels": await rows(db, f"""
            with listening as (
                select split_part(t.key, ':', 1) as channel_id, sum((t.value->>'seconds')::double precision) as seconds
                from music.listening l cross join lateral jsonb_each(l.activity->'tracks') t(key, value)
                group by 1
            )
            select c.id, coalesce(nullif(c.title, ''), i.title, '') as name, c.title, c.owner_id, c.requested_by,
                c.status, c.visibility, c.tier, {INVITE_ONLY} as invite_only, c.telegram_invite,
                c.avatar_revision is not null or i.photo_url is not null as has_avatar,
                c.follow_invite_hash is not null as follow_invite_active,
                t.tracks, t.ready, t.seconds, t.bytes, i.scan_started is not null as scanning,
                coalesce(l.seconds, 0) as listening_seconds, to_jsonb(ch) - 'job_id' - 'offset_id' as data_check,
                (select count(*) from music.follows f where f.channel_id = c.id) as followers,
                (select count(*) from music.favorites f where f.channel_id = c.id) as likes
            from music.channels c
            left join music.imports i using (generation)
            left join music.channel_checks ch on ch.channel_id = c.id
            left join listening l on l.channel_id = c.id
            cross join lateral (
                select count(*) as tracks, count(data->>'audio_url') as ready,
                    coalesce(sum((data->>'duration')::double precision), 0) as seconds,
                    coalesce(sum((data->>'size')::bigint), 0)::bigint as bytes
                from music.import_tracks where generation = c.generation
            ) t
            order by (c.status = 'pending') desc, c.status, c.id
            """),
    }


CHECK_COLUMNS = "channel_id, status, tracks, seconds, bytes, missing_duration, error, updated_at"


@api.get("/admin/channel-check")
async def external_channel_data_check(admin: Admin, db: DB):
    return await one(db, f"""
        select {CHECK_COLUMNS}, source_id from music.channel_checks where external_owner = %s
        """, (admin["id"],))


@api.post("/admin/channel-check", status_code=202)
async def queue_external_channel_check(body: ChannelRequest, admin: Admin, db: DB):
    check = await one(db, f"""
        insert into music.channel_checks as ch (external_owner, source_id, source_invite)
        values (%s, %s, %s)
        on conflict (external_owner) do update set job_id = excluded.job_id, offset_id = 0, tracks = 0,
            seconds = 0, bytes = 0, missing_duration = 0, updated_at = now(), status = 'queued',
            error = null, source_id = excluded.source_id, source_invite = excluded.source_invite
        where ch.status <> 'queued'
        returning {CHECK_COLUMNS}, source_id
        """, (admin["id"], body.id, body.invite))
    if not check:
        raise HTTPException(409, "Wait for your current Telegram check to finish.")
    return check


@api.get("/admin/users/{user_id}/listening")
async def admin_user_listening(user_id: UUID, _admin: Admin, db: DB):
    if not await one(db, "select id from music.users where id = %s", (user_id,)):
        raise HTTPException(404, "User not found.")
    return await user_listening_history(db, user_id)


@api.get("/admin/channels/{channel}/check")
async def channel_data_check(channel: ChannelId, _admin: Admin, db: DB):
    check = await one(db, f"select {CHECK_COLUMNS} from music.channel_checks where channel_id = %s", (channel,))
    if not check:
        raise HTTPException(404, "No data check has been requested for this channel.")
    return check


@api.post("/admin/channels/{channel}/check", status_code=202)
async def queue_channel_data_check(channel: ChannelId, _admin: Admin, db: DB):
    async with db.transaction():
        if not await one(db, "select id from music.channels where id = %s for key share", (channel,)):
            raise HTTPException(404, "Channel not found.")
        check = await one(db, f"""
            insert into music.channel_checks as ch (channel_id)
            values (%s)
            on conflict (channel_id) do update set job_id = excluded.job_id, offset_id = 0, tracks = 0,
                seconds = 0, bytes = 0, missing_duration = 0, updated_at = now(), status = 'queued', error = null
            where ch.status <> 'queued'
            returning {CHECK_COLUMNS}
            """, (channel,))
        return check or await channel_data_check(channel, _admin, db)


@api.put("/admin/users/{user_id}")
async def admin_edit_user(user_id: UUID, body: ProfileInput, _admin: Admin, db: DB):
    await db.execute("update music.users set display_name = %s where id = %s", (body.display_name, user_id))
    return {"ok": True}


@api.delete("/admin/users/{user_id}")
async def admin_delete_user(user_id: UUID, admin: Admin, db: DB):
    if user_id == admin["id"]:
        raise HTTPException(400, "Use Account settings to delete your own account.")
    if not await one(db, "delete from music.users where id = %s and not is_admin returning id", (user_id,)):
        raise HTTPException(404, "Deletable user not found.")
    return {"ok": True}


@api.post("/admin/channels/{channel}", status_code=201)
@api.patch("/admin/channels/{channel}")
async def admin_save_channel(channel: ChannelId, body: ChannelEdit, request: Request, _admin: Admin, db: DB):
    visibility = body.visibility
    async with db.transaction():
        if body.owner_id and not await one(db, "select id from music.users where id = %s for key share", (body.owner_id,)):
            raise HTTPException(404, "Owner not found.")
        if request.method == "PATCH":
            current = await one(db, f"""
                select status, visibility, generation, requested_by, {INVITE_ONLY} as invite_only
                from music.channels where id = %s for update
                """, (channel,))
            if not current:
                raise HTTPException(404, "Channel not found.")
            if current["invite_only"]:
                if not body.owner_id:
                    raise HTTPException(400, "Invite-only channels need an owner.")
                if visibility not in (None, current["visibility"]):
                    raise HTTPException(400, "Only the channel owner can change music visibility in their profile.")
                visibility = current["visibility"]
        if visibility is None:
            raise HTTPException(400, "Choose a music visibility.")
        if not body.owner_id and visibility == "private":
            raise HTTPException(400, "Private channels need an owner.")
        fields = (body.title, body.owner_id, body.status, visibility, body.tier, channel)
        if request.method == "POST":
            if not await one(db, """
                insert into music.channels (title, owner_id, status, visibility, tier, id)
                values (%s, %s, %s, %s, %s, %s) on conflict (id) do nothing returning id
                """, fields):
                raise HTTPException(409, "This channel already exists. Edit it from the channel list.")
        else:
            await db.execute("""
                update music.channels set title = %s, owner_id = %s, status = %s, visibility = %s, tier = %s
                where id = %s
                """, fields)
            if body.status == "approved" and current["status"] != "approved" and current["requested_by"]:
                title = body.title or ("Your Telegram channel" if current["invite_only"] else f"@{channel}")
                await db.execute("""
                    insert into music.notifications (user_id, channel_id, generation, title)
                    select id, %s, %s, %s from music.users where id = %s on conflict do nothing
                    """, (channel, current["generation"], title, current["requested_by"]))
    return {"ok": True}


@api.delete("/admin/channels/{channel}")
async def admin_delete_channel(channel: ChannelId, _admin: Admin, db: DB):
    await db.execute("delete from music.channels where id = %s", (channel,))
    return {"ok": True}
