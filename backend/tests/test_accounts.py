"""Exercise the accounts router without touching the default stats database."""

from collections import deque
from contextlib import closing

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.app import accounts, stats_db


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(stats_db, "_DB_PATH", tmp_path / "accounts.db")
    monkeypatch.setattr(accounts, "_attempts", deque())
    stats_db.init_db()
    accounts.init_db()
    app = FastAPI()
    app.include_router(accounts.router)
    with TestClient(app) as client:
        yield client


PASSWORD = "the same test password"


def register(client, username):
    response = client.post("/accounts/register", json={"username": username, "password": PASSWORD})
    assert response.status_code == 201
    body = response.json()
    return body["user"], {"Authorization": "Bearer " + body["token"]}


def test_sessions_case_insensitive_login_and_expiry(client, monkeypatch):
    alice, phone = register(client, "Alice")
    assert alice == {"id": alice["id"], "username": "Alice", "rating": 1200}
    credentials = {"username": "ALICE", "password": PASSWORD}
    assert client.post("/accounts/register", json=credentials).status_code == 409
    bad_login = client.post("/accounts/login", json={**credentials, "password": "wrong password"})
    unknown = client.post("/accounts/login", json={**credentials, "username": "Nobody"})
    assert bad_login.status_code == unknown.status_code == 401
    assert bad_login.json() == unknown.json()

    login = client.post("/accounts/login", json=credentials).json()
    assert login["user"] == alice
    desktop = {"Authorization": "Bearer " + login["token"]}
    assert phone != desktop
    accounts.init_db()
    assert client.get("/accounts/me", headers=phone).json() == alice
    assert client.post("/accounts/logout", headers=phone).json() == {"ok": True}
    assert client.get("/accounts/me", headers=phone).status_code == 401
    assert client.get("/accounts/me", headers=desktop).json() == alice
    future = accounts.time() + accounts._SESSION_SECONDS
    monkeypatch.setattr(accounts, "time", lambda: future)
    assert client.get("/friends", headers=desktop).status_code == 401


def test_credentials_and_requests_are_checked(client):
    for invalid in [
        {"username": "a", "password": PASSWORD},
        {"username": "a b", "password": PASSWORD},
        {"username": "a" * 21, "password": PASSWORD},
        {"username": "alice", "password": "short"},
        {"username": "alice", "password": " " * 8},
        {"username": "alice", "password": "a" * 129},
    ]:
        response = client.post("/accounts/register", json=invalid)
        assert response.status_code == 400
        assert invalid["password"] not in response.text
    assert client.get("/accounts/me").status_code == 401
    assert client.post("/friends", json={"username": "Bob"}).status_code == 401
    assert client.get("/friends", headers={"Authorization": "Basic abc"}).status_code == 401


def test_only_recipients_can_accept_and_either_party_can_remove(client):
    alice, a = register(client, "Alice")
    bob, b = register(client, "Bob")
    # Identical passwords have independent salts. Only digests are persisted.
    with closing(stats_db._connect()) as db:
        hashes = db.execute("SELECT password_hash, salt FROM users").fetchall()
        assert hashes[0][0] != hashes[1][0] and hashes[0][1] != hashes[1][1]
        assert PASSWORD.encode() not in hashes[0][0]
        assert {row[0] for row in db.execute("SELECT token_hash FROM sessions")} == {
            accounts._token_hash(headers["Authorization"].split()[1]) for headers in (a, b)
        }

    def send(headers, name):
        return client.post("/friends", headers=headers, json={"username": name})

    assert send(a, "alice").status_code == 400
    assert send(a, "Ghost").status_code == 404
    assert send(a, "bob").json() == {"incoming": [], "outgoing": [bob], "friends": []}
    assert send(a, "Bob").status_code == 409
    assert send(b, "Alice").status_code == 409
    assert client.get("/friends", headers=b).json()["incoming"] == [alice]
    assert not accounts.are_friends(alice["id"], bob["id"])

    alice_path = "/friends/" + alice["id"]
    bob_path = "/friends/" + bob["id"]
    assert client.post(bob_path + "/accept", headers=a).status_code == 404
    assert client.delete(alice_path, headers=b).json()["incoming"] == []
    assert send(a, "Bob").status_code == 200
    assert client.delete(bob_path, headers=a).json()["outgoing"] == []
    assert send(a, "Bob").status_code == 200
    accepted = client.post(alice_path + "/accept", headers=b).json()
    assert accepted == {"friends": [alice], "outgoing": [], "incoming": []}
    assert accounts.are_friends(alice["id"], bob["id"])
    assert accounts.are_friends(bob["id"], alice["id"])
    assert client.get("/friends", headers=a).json()["friends"] == [bob]
    assert client.delete(bob_path, headers=a).json()["friends"] == []
    assert not accounts.are_friends(alice["id"], bob["id"])
    assert client.get("/friends", headers=b).json()["friends"] == []


def test_login_rate_limit_recovers_after_a_minute(client, monkeypatch):
    monkeypatch.setattr(accounts, "_hash_password", lambda password, salt: b"test")
    monkeypatch.setattr(accounts, "monotonic", lambda: 0)
    credentials = {"username": "Alice", "password": PASSWORD}
    for _ in range(10):
        assert client.post("/accounts/login", json=credentials).status_code == 401
    assert client.post("/accounts/login", json=credentials).status_code == 429
    monkeypatch.setattr(accounts, "monotonic", lambda: 60)
    assert client.post("/accounts/login", json=credentials).status_code == 401
