import sqlite3
from collections import deque
from contextlib import closing

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.app import accounts, ratings, stats_db


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setattr(stats_db, "_DB_PATH", tmp_path / "stats.db")
    monkeypatch.setattr(accounts, "_attempts", deque())
    stats_db.init_db()
    accounts.init_db()
    ratings.init_db()
    with closing(stats_db._connect()) as db:
        db.executemany(
            "INSERT INTO users(id, username, password_hash, salt) VALUES (?, ?, X'00', X'00')",
            [("b", "Bob"), ("c", "Carol")],
        )
        yield db


def test_elo_uses_current_ratings_and_returns_the_original_change_on_retry(database):
    assert ratings.get_result("one") is None
    first = ratings.record_match("one", "b", "c", 1, 5, "BLACK")
    assert first == {
        "WHITE": {"before": 1200, "after": 1184},
        "BLACK": {"before": 1200, "after": 1216},
    }
    # An upset earns more points than the first, evenly matched win.
    second = ratings.record_match("two", "b", "c", 3, 0, "WHITE")
    assert second == {
        "WHITE": {"before": 1184, "after": 1201},
        "BLACK": {"before": 1216, "after": 1199},
    }
    ratings.init_db()
    assert ratings.record_match("one", "b", "c", 1, 5, "BLACK") == first
    assert ratings.get_result("one") == first
    assert dict(database.execute("SELECT id, rating FROM users")) == {"b": 1201, "c": 1199}


def test_rating_and_result_roll_back_together(database):
    database.execute(
        """CREATE TRIGGER fail_second_rating BEFORE UPDATE ON users WHEN OLD.id = 'c'
           BEGIN SELECT RAISE(ABORT, 'unavailable'); END"""
    )
    with pytest.raises(sqlite3.IntegrityError, match="unavailable"):
        ratings.record_match("one", "b", "c", 1, 0, "WHITE")
    assert ratings.get_result("one") is None
    assert dict(database.execute("SELECT id, rating FROM users")) == {"b": 1200, "c": 1200}


@pytest.mark.parametrize("other", ["b", "missing"])
def test_requires_distinct_existing_accounts(other):
    with pytest.raises(ValueError):
        ratings.record_match("one", "b", other, 1, 0, "WHITE")
    assert ratings.get_result("one") is None


def test_opponents_are_personal_combine_colors_and_show_current_rating():
    app = FastAPI()
    app.include_router(accounts.router)
    app.include_router(ratings.router)
    client = TestClient(app)
    assert client.get("/opponents").status_code == 401
    session = client.post(
        "/accounts/register", json={"username": "Alice", "password": "Test-passphrase123!"}
    ).json()
    client.headers["Authorization"] = f"Bearer {session['token']}"
    me = session["user"]["id"]
    assert client.get("/opponents").json() == []

    ratings.record_match("one", me, "b", 5, 3, "WHITE")
    ratings.record_match("two", "c", me, 0, 1, "BLACK")
    ratings.record_match("three", "b", me, 4, 1, "WHITE")
    latest = ratings.record_match("four", "b", "c", 0, 1, "BLACK")
    assert client.get("/opponents").json() == [
        {
            "user": {"id": "b", "username": "Bob", "rating": latest["WHITE"]["after"]},
            "wins": 1, "losses": 1, "points_for": 6, "points_against": 7,
        },
        {
            "user": {"id": "c", "username": "Carol", "rating": latest["BLACK"]["after"]},
            "wins": 1, "losses": 0, "points_for": 1, "points_against": 0,
        },
    ]
