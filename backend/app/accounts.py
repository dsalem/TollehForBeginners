"""Optional player accounts, bearer sessions and mutual friendships."""

from __future__ import annotations

import hashlib
import re
import secrets
import sqlite3
from collections import deque
from contextlib import closing, contextmanager
from threading import BoundedSemaphore, Lock
from time import monotonic, time
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, SecretStr

from . import stats_db

router = APIRouter()
_SESSION_SECONDS = 30 * 24 * 60 * 60
_hash_slots = BoundedSemaphore(2)
_attempt_lock = Lock()
_attempts: deque[tuple[float, str]] = deque()


@contextmanager
def _database():
    with stats_db._LOCK, closing(stats_db._connect()) as db, db:
        db.row_factory = sqlite3.Row
        yield db


def init_db() -> None:
    with _database() as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                username TEXT NOT NULL COLLATE NOCASE UNIQUE,
                rating INTEGER NOT NULL DEFAULT 1200,
                password_hash BLOB NOT NULL,
                salt BLOB NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash BLOB PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id),
                expires_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
            CREATE TABLE IF NOT EXISTS friendships (
                sender TEXT NOT NULL REFERENCES users(id),
                recipient TEXT NOT NULL REFERENCES users(id),
                accepted INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (sender, recipient),
                CHECK (sender <> recipient)
            );
            CREATE INDEX IF NOT EXISTS friendship_inbox ON friendships(recipient);
            CREATE UNIQUE INDEX IF NOT EXISTS friendship_pair
                ON friendships(min(sender, recipient), max(sender, recipient));
        """)


class User(BaseModel):
    id: str
    username: str
    rating: int


class Session(BaseModel):
    token: str
    user: User


class FriendList(BaseModel):
    friends: list[User]
    incoming: list[User]
    outgoing: list[User]


class Username(BaseModel):
    username: str = ""

    def normalized(self) -> str:
        name = self.username.strip()
        if not re.fullmatch(r"[A-Za-z0-9_]{3,20}", name):
            raise HTTPException(400, "Use 3–20 letters, numbers or underscores for your username.")
        return name


class Credentials(Username):
    password: SecretStr = SecretStr("")


def _limit(key: str, per_minute: int) -> None:
    # The game server uses a single worker. Keep the last minute bounded
    # even if requests arrive from many different addresses.
    with _attempt_lock:
        now = monotonic()
        while _attempts and _attempts[0][0] <= now - 60:
            _attempts.popleft()
        if len(_attempts) >= 1000 or sum(k == key for _, k in _attempts) >= per_minute:
            raise HTTPException(429, "Too many attempts. Try again in a minute.")
        _attempts.append((now, key))


def _credentials(body: Credentials, request: Request) -> tuple[str, str]:
    name = body.normalized()
    password = body.password.get_secret_value()
    if not 8 <= len(password) <= 128 or not password.strip():
        raise HTTPException(400, "Use a password with 8–128 characters.")
    _limit("address:" + (request.client.host if request.client else "unknown"), 40)
    _limit("username:" + name.lower(), 10)
    return name, password


def _hash_password(password: str, salt: bytes) -> bytes:
    # Limit simultaneous memory use and keep expensive work outside the DB lock.
    with _hash_slots:
        return hashlib.scrypt(
            password.encode(), salt=salt, n=2**15, r=8, p=3, maxmem=64 * 1024 * 1024
        )


def _token_hash(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def _new_session(db: sqlite3.Connection, user_id: str) -> Session:
    token = secrets.token_urlsafe(32)
    now = int(time())
    db.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
    db.execute(
        "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
        (_token_hash(token), user_id, now + _SESSION_SECONDS),
    )
    row = db.execute("SELECT id, username, rating FROM users WHERE id = ?", (user_id,)).fetchone()
    return Session(token=token, user=User(**row))


@router.post("/accounts/register", status_code=201)
def register(body: Credentials, request: Request) -> Session:
    username, password = _credentials(body, request)
    user_id = str(uuid4())
    salt = secrets.token_bytes(16)
    digest = _hash_password(password, salt)
    with _database() as db:
        db.execute("BEGIN IMMEDIATE")
        created = db.execute(
            """INSERT INTO users (id, username, salt, password_hash)
               VALUES (?, ?, ?, ?) ON CONFLICT(username) DO NOTHING""",
            (user_id, username, salt, digest),
        )
        if not created.rowcount:
            raise HTTPException(409, "That username is taken.")
        return _new_session(db, user_id)


@router.post("/accounts/login")
def login(body: Credentials, request: Request) -> Session:
    username, password = _credentials(body, request)
    with _database() as db:
        row = db.execute(
            "SELECT id, salt, password_hash FROM users WHERE username = ?", (username,)
        ).fetchone()
    digest = _hash_password(password, row["salt"] if row else bytes(16))
    if not row or not secrets.compare_digest(digest, row["password_hash"]):
        raise HTTPException(401, "Incorrect username or password.")
    with _database() as db:
        return _new_session(db, row["id"])


def _bearer(authorization: str) -> bytes:
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(401, "Sign in again.")
    return _token_hash(token)


def optional_user(authorization: Annotated[str | None, Header()] = None) -> User | None:
    if authorization is None:
        return None
    with _database() as db:
        row = db.execute(
            """SELECT u.id, u.username, u.rating FROM users u
               JOIN sessions s ON s.user_id = u.id
               WHERE s.token_hash = ? AND s.expires_at > ?""",
            (_bearer(authorization), int(time())),
        ).fetchone()
    if row is None:
        raise HTTPException(401, "Session expired. Sign in again.")
    return User(**row)


OptionalUser = Annotated[User | None, Depends(optional_user)]


def require_user(user: OptionalUser) -> User:
    if user is None:
        raise HTTPException(401, "Sign in to continue.")
    return user


CurrentUser = Annotated[User, Depends(require_user)]


@router.get("/accounts/me")
def me(user: CurrentUser) -> User:
    return user


@router.post("/accounts/logout")
def logout(authorization: Annotated[str, Header()] = "") -> dict[str, bool]:
    digest = _bearer(authorization)
    with _database() as db:
        db.execute("DELETE FROM sessions WHERE token_hash = ?", (digest,))
    return {"ok": True}


_PAIR = "(sender = ? AND recipient = ?) OR (sender = ? AND recipient = ?)"


def are_friends(id1: str, id2: str) -> bool:
    with _database() as db:
        row = db.execute(
            f"SELECT accepted FROM friendships WHERE {_PAIR}", (id1, id2, id2, id1)
        ).fetchone()
    return bool(row and row["accepted"])


def match_players(white_id: str, black_id: str) -> tuple[User, User]:
    """Record both ratings as of pairing, even if the challenge was sent days ago."""
    with _database() as db:
        rows = db.execute(
            "SELECT id, username, rating FROM users WHERE id IN (?, ?)", (white_id, black_id)
        )
        players = {row["id"]: User(**row) for row in rows}
    if len(players) != 2:
        raise HTTPException(409, "Both accounts must be available to start this match.")
    return players[white_id], players[black_id]


def _list(db: sqlite3.Connection, user_id: str) -> FriendList:
    result = FriendList(friends=[], incoming=[], outgoing=[])
    rows = db.execute(
        """SELECT u.id, u.username, u.rating, f.sender, f.accepted
           FROM friendships f JOIN users u
             ON u.id = CASE WHEN f.sender = ? THEN f.recipient ELSE f.sender END
           WHERE f.sender = ? OR f.recipient = ? ORDER BY u.username""",
        (user_id, user_id, user_id),
    )
    for row in rows:
        if row["accepted"]:
            target = result.friends
        elif row["sender"] == user_id:
            target = result.outgoing
        else:
            target = result.incoming
        target.append(User(**row))
    return result


@router.get("/friends")
def get_friends(user: CurrentUser) -> FriendList:
    with _database() as db:
        return _list(db, user.id)


@router.post("/friends")
def send_request(body: Username, user: CurrentUser) -> FriendList:
    name = body.normalized()
    _limit("friends:" + user.id, 20)
    with _database() as db:
        other = db.execute("SELECT id FROM users WHERE username = ?", (name,)).fetchone()
        if not other:
            raise HTTPException(404, "No player found with that username.")
        if other["id"] == user.id:
            raise HTTPException(400, "Enter a different player’s username.")
        sent = db.execute(
            "INSERT OR IGNORE INTO friendships (sender, recipient) VALUES (?, ?)",
            (user.id, other["id"]),
        )
        if not sent.rowcount:
            raise HTTPException(409, "You’re already friends or have a pending request.")
        return _list(db, user.id)


@router.post("/friends/{user_id}/accept")
def accept_request(user_id: str, user: CurrentUser) -> FriendList:
    with _database() as db:
        accepted = db.execute(
            "UPDATE friendships SET accepted = 1 WHERE sender = ? AND recipient = ? AND accepted = 0",
            (user_id, user.id),
        )
        if not accepted.rowcount:
            raise HTTPException(404, "No pending request from that player.")
        return _list(db, user.id)


@router.delete("/friends/{user_id}")
def remove(user_id: str, user: CurrentUser) -> FriendList:
    with _database() as db:
        db.execute(f"DELETE FROM friendships WHERE {_PAIR}", (user_id, user.id, user.id, user_id))
        return _list(db, user.id)
