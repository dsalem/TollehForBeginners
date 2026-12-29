"""Full online matches with signed-in and anonymous seats."""

from collections import deque
from itertools import cycle

import pytest
from fastapi.testclient import TestClient

from backend.app import accounts, main, ratings, stats_db
from backend.app.snapshots import SnapshotStore


@pytest.fixture(autouse=True)
def restart(tmp_path, monkeypatch):
    monkeypatch.setattr(stats_db, "_DB_PATH", tmp_path / "stats.db")
    monkeypatch.setattr(accounts, "_attempts", deque())
    stats_db.init_db()
    accounts.init_db()
    ratings.init_db()
    rolls = cycle([2, 1])  # White opens each game.
    monkeypatch.setattr(main, "randint", lambda a, b: next(rolls))

    def reload():
        for state in ("IN_MEMORY_GAMES", "GAME_MOVE_HISTORY", "ONLINE_LOBBIES", "ONLINE_GAME_SESSIONS"):
            monkeypatch.setattr(main, state, {})
        monkeypatch.setattr(main, "SNAPSHOTS", SnapshotStore(tmp_path / "matches.db"))

    reload()
    return reload


def register(name):
    client = TestClient(main.app)
    session = client.post(
        "/accounts/register", json={"username": name, "password": "test passphrase"}
    ).raise_for_status().json()
    client.headers["Authorization"] = "Bearer " + session["token"]
    return client


def profile(client):
    return client.get("/accounts/me").raise_for_status().json()


def invite(alice, bob):
    lobby = alice.post("/lobbies", json={"friend_id": profile(bob)["id"], "match_length": 3})
    return "/lobbies/" + lobby.raise_for_status().json()["lobby_code"]


@pytest.fixture
def friends():
    alice, bob = register("Alice"), register("Bob")
    alice.post("/friends", json={"username": "Bob"}).raise_for_status()
    bob.post(f"/friends/{profile(alice)['id']}/accept").raise_for_status()
    return alice, bob


def test_challenge_requires_mutual_friendship_and_only_reaches_recipient(friends):
    alice, bob = friends
    stranger, anonymous = register("Casey"), TestClient(main.app)
    request = {"friend_id": profile(bob)["id"]}
    assert anonymous.get("/social").status_code == 401
    assert anonymous.post("/lobbies", json=request).status_code == 401
    stranger.post("/friends", json={"username": "Bob"}).raise_for_status()
    assert stranger.post("/lobbies", json=request).status_code == 403

    path = invite(alice, bob)
    assert bob.get("/social").json()["invites"] == [{
        "lobby_code": path.split("/")[-1], "host": profile(alice), "match_length": 3,
    }]
    assert stranger.get("/social").json()["invites"] == []
    assert stranger.delete(path + "/invite").status_code == 403
    for outsider in (stranger, anonymous):
        assert outsider.get(path).status_code == 403
        assert outsider.post(path + "/join").status_code == 403
    assert alice.get(path).status_code == bob.get(path).status_code == 200
    assert bob.post("/lobbies", json={"friend_id": profile(alice)["id"]}).status_code == 409

    alice.delete(f"/friends/{request['friend_id']}").raise_for_status()
    assert bob.get("/social").json()["invites"] == []
    assert bob.post(path + "/join").status_code == 403


def test_cancel_decline_and_expiry_close_the_seat(friends, monkeypatch):
    alice, bob = friends
    for player in (alice, bob):
        path = invite(alice, bob)
        player.delete(path + "/invite").raise_for_status()
        assert bob.post(path + "/join").status_code == 404
        assert bob.get("/social").json()["invites"] == []

    path = invite(alice, bob)
    later = main.monotonic() + 301
    monkeypatch.setattr(main, "monotonic", lambda: later)
    assert bob.get("/social").json()["invites"] == []
    assert bob.post(path + "/join").status_code == 404


def resign(path, alice, bob, host, guest, number=1, multiplier=1):
    offer = {"player": "WHITE", "game_number": number, "turn_index": 0, "multiplier": multiplier}
    alice.post(path + "/resign/offer", params=host, json=offer).raise_for_status()
    response = {**offer, "player": "BLACK", "accept": True}
    return bob.post(path + "/resign/respond", params=guest, json=response).raise_for_status().json()


def test_restored_challenge_binds_seats_and_rates_only_the_finished_match(friends, restart):
    alice, bob = friends
    lobby = alice.post("/lobbies", json={"friend_id": profile(bob)["id"], "match_length": 3}).json()
    room = "/lobbies/" + lobby["lobby_code"]
    joined = bob.post(room + "/join").raise_for_status().json()
    assert alice.delete(room + "/invite").status_code == 409
    assert bob.get("/social").json()["invites"] == []
    path = "/games/" + joined["game_id"]
    host, guest = {"player_id": lobby["player_id"]}, {"player_id": joined["player_id"]}

    restart()
    assert alice.post(room + "/join", json=host).json()["game_id"] == joined["game_id"]
    assert bob.post(room + "/join", json=host).status_code == 403
    state = alice.get(path).json()
    assert state["players"] == {"WHITE": profile(alice), "BLACK": profile(bob)}
    assert alice.post(path + "/analysis").status_code == 403
    turn = alice.get(path + "/legal-moves").json()["moves"][0]
    for outsider in (bob, TestClient(main.app)):
        assert outsider.post(path + "/move", params=host, json=turn).status_code == 403

    first = resign(path, alice, bob, host, guest, multiplier=2)
    assert first["score"]["BLACK"] == 2 and first["rating_result"] is None
    assert bob.get("/opponents").json() == [] and profile(bob)["rating"] == 1200
    restart()
    end = resign(path, alice, bob, host, guest, number=2)
    assert end["rating_result"] == {
        "WHITE": {"before": 1200, "after": 1184}, "BLACK": {"before": 1200, "after": 1216},
    }
    restart()
    assert alice.get(path).json() == end
    main._save_game(main.IN_MEMORY_GAMES[joined["game_id"]])
    assert profile(alice)["rating"] == 1184 and profile(bob)["rating"] == 1216
    assert alice.get("/social").json()["opponents"] == [{
        "user": profile(bob), "wins": 0, "losses": 1, "points_for": 0, "points_against": 3,
    }]
    assert bob.get("/opponents").json()[0]["wins"] == 1


def test_two_accounts_using_a_code_are_rated_without_snapshots(monkeypatch):
    monkeypatch.setattr(main, "SNAPSHOTS", None)
    alice, bob = register("Alice"), register("Bob")
    lobby = alice.post("/lobbies").raise_for_status().json()
    room = "/lobbies/" + lobby["lobby_code"]
    assert bob.get(room).json()["status"] == "WAITING_FOR_OPPONENT"
    joined = bob.post(room + "/join").raise_for_status().json()
    host, guest = {"player_id": lobby["player_id"]}, {"player_id": joined["player_id"]}
    end = resign("/games/" + joined["game_id"], alice, bob, host, guest)
    assert end["rating_result"]["BLACK"]["after"] == 1216
    assert alice.get("/friends").json()["friends"] == []
    assert alice.get("/opponents").json()[0]["user"] == profile(bob)


@pytest.mark.parametrize("signed_host", [True, False])
def test_public_code_with_one_anonymous_player_stays_unrated(signed_host):
    account, anonymous = register("Alice"), TestClient(main.app)
    alice, bob = (account, anonymous) if signed_host else (anonymous, account)
    lobby = alice.post("/lobbies").raise_for_status().json()
    join = f"/lobbies/{lobby['lobby_code']}/join"
    if signed_host:
        assert alice.post(join).status_code == 409
    joined = bob.post(join).raise_for_status().json()
    host, guest = {"player_id": lobby["player_id"]}, {"player_id": joined["player_id"]}
    end = resign("/games/" + joined["game_id"], alice, bob, host, guest)
    assert end["winner"] == "BLACK" and end["rating_result"] is None
    assert account.get("/opponents").json() == [] and profile(account)["rating"] == 1200
