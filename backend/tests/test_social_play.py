"""Full online matches with signed-in and anonymous seats."""

from collections import deque
from itertools import cycle

import pytest
from fastapi.testclient import TestClient

from backend.app import accounts, main, ratings, snapshots, stats_db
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
    # Non-friend rematches stay private on the original results page.
    rematch = "/games/" + joined["game_id"] + "/rematch"
    dice = {**bob.post("/dice/commit").json(), "client_seed": "aa" * 32}
    sent = bob.post(rematch, params=guest, json={"action": "offer", "dice": dice}).raise_for_status().json()
    assert not sent["by_turn"]
    assert not alice.get("/social").json()["invites"]
    assert not bob.get("/social").json()["sent"]
    accepted = alice.post(rematch, params=host, json={
        "action": "accept", "lobby_code": sent["lobby_code"], "guest_seed": "bb" * 32,
    }).raise_for_status().json()
    players = alice.get("/games/" + accepted["game_id"]).json()["players"]
    assert players == {"WHITE": profile(bob), "BLACK": profile(alice)}


@pytest.mark.parametrize("signed_host", [True, False])
def test_public_code_with_one_anonymous_player_stays_unrated(signed_host):
    account, anonymous = register("Alice"), TestClient(main.app)
    alice, bob = (account, anonymous) if signed_host else (anonymous, account)
    lobby = alice.post("/lobbies").raise_for_status().json()
    join = f"/lobbies/{lobby['lobby_code']}/join"
    if signed_host:
        assert alice.post(join).status_code == 409
    joined = bob.post(join).raise_for_status().json()
    assert not joined["account_bound"]
    assert not alice.post(join, json={"player_id": lobby["player_id"]}).json()["account_bound"]
    host, guest = {"player_id": lobby["player_id"]}, {"player_id": joined["player_id"]}
    end = resign("/games/" + joined["game_id"], alice, bob, host, guest)
    assert end["winner"] == "BLACK" and end["rating_result"] is None
    assert account.get("/opponents").json() == [] and profile(account)["rating"] == 1200


def test_async_friend_invite_and_turn_survive_restart_and_new_session(friends, restart):
    alice, bob = friends
    stranger = register("Casey")
    invitation = {"friend_id": profile(bob)["id"], "by_turn": True, "match_length": 3}
    room = alice.post("/lobbies", json=invitation).raise_for_status().json()
    code = room["lobby_code"]
    path = "/lobbies/" + code
    restart()
    assert alice.get("/social").json()["sent"][0]["lobby_code"] == code
    assert bob.get("/social").json()["invites"][0]["by_turn"]
    assert alice.post("/lobbies", json=invitation).status_code == 409
    assert stranger.post(path + "/join").status_code == 403
    # Both ratings can change while the invitation waits.
    live = alice.post("/lobbies").json()
    opponent = bob.post("/lobbies/" + live["lobby_code"] + "/join").json()
    resign("/games/" + opponent["game_id"], alice, bob,
           {"player_id": live["player_id"]}, {"player_id": opponent["player_id"]})
    joined = bob.post(path + "/join").raise_for_status().json()
    assert joined["account_bound"]
    assert alice.get("/games/" + joined["game_id"]).json()["players"] == {
        "WHITE": profile(alice), "BLACK": profile(bob),
    }
    restart()
    other_device = TestClient(main.app)
    session = other_device.post("/accounts/login", json={
        "username": "Alice", "password": "test passphrase",
    }).raise_for_status().json()
    other_device.headers["Authorization"] = "Bearer " + session["token"]
    active = other_device.get("/social").raise_for_status().json()
    assert active["sent"] == [] and active["matches"][0]["your_turn"]
    assert not bob.get("/social").json()["matches"][0]["your_turn"]
    assert stranger.get("/social").json()["matches"] == []
    assert stranger.post(path + "/join").status_code == 409
    assert TestClient(main.app).post(path + "/join").status_code == 409
    recovered = other_device.post(path + "/join").json()
    assert recovered["player_id"] == room["player_id"] and recovered["account_bound"]
    assert bob.post(path + "/join").json()["player_id"] == joined["player_id"]
    game = "/games/" + joined["game_id"]
    other_device.post(game + "/resign/offer", params={"player_id": room["player_id"]}, json={
        "player": "WHITE", "game_number": 1, "turn_index": 0, "multiplier": 1,
    }).raise_for_status()
    restart()
    response = bob.get("/social").json()["matches"][0]
    assert response["action"] == "resignation" and response["your_turn"]
    assert not alice.get("/social").json()["matches"][0]["your_turn"]


def test_async_cancel_requires_participant_and_survives_restart(friends, restart):
    alice, bob = friends
    request = {"friend_id": profile(bob)["id"], "by_turn": True}
    room = alice.post("/lobbies", json=request).json()
    path = "/lobbies/" + room["lobby_code"]
    assert register("Casey").delete(path + "/invite").status_code == 403
    bob.delete(path + "/invite").raise_for_status()
    restart()
    assert alice.get("/social").json()["sent"] == []
    assert bob.post(path + "/join").status_code == 404


@pytest.mark.parametrize("by_turn", [False, True])
def test_pending_invite_is_unique_per_friend_pair_across_paces_and_directions(friends, by_turn):
    alice, bob = friends
    to_bob, to_alice = {"friend_id": profile(bob)["id"]}, {"friend_id": profile(alice)["id"]}
    first = alice.post("/lobbies", json={**to_bob, "by_turn": by_turn}).raise_for_status().json()
    for pace in (True, False):
        assert alice.post("/lobbies", json={**to_bob, "by_turn": pace}).status_code == 409
        assert bob.post("/lobbies", json={**to_alice, "by_turn": pace}).status_code == 409
    sent = alice.get("/social").json()["sent"]
    assert len(sent) == 1 and sent[0]["by_turn"] is by_turn
    assert sent[0]["lobby_code"] == first["lobby_code"]
    assert len(bob.get("/social").json()["invites"]) == 1
    bob.delete(f"/lobbies/{first['lobby_code']}/invite").raise_for_status()
    assert not alice.get("/social").json()["sent"]
    bob.post("/lobbies", json={**to_alice, "by_turn": not by_turn}).raise_for_status()


def test_async_expiry_and_cube_reply_when_only_the_accounts_db_is_configured(
    friends, restart, monkeypatch,
):
    alice, bob = friends
    monkeypatch.setattr(main, "SNAPSHOTS", None)
    invitation = {"friend_id": profile(bob)["id"], "by_turn": True, "match_length": 3}
    expired = alice.post("/lobbies", json=invitation).raise_for_status().json()
    later = main.time() + SnapshotStore.RETENTION_SECONDS + 1
    monkeypatch.setattr(snapshots, "time", lambda: later)
    monkeypatch.setattr(main, "time", lambda: later)
    assert not bob.get("/social").json()["invites"]
    assert bob.post(f"/lobbies/{expired['lobby_code']}/join").status_code == 404
    room = alice.post("/lobbies", json=invitation).raise_for_status().json()
    restart()
    monkeypatch.setattr(main, "SNAPSHOTS", None)
    code = room["lobby_code"]
    joined = bob.post(f"/lobbies/{code}/join").raise_for_status().json()
    path = "/games/" + joined["game_id"]
    move = alice.get(path + "/legal-moves").json()["moves"][0]
    alice.post(path + "/move", params={"player_id": room["player_id"]}, json=move).raise_for_status()
    assert bob.get("/social").json()["matches"][0]["your_turn"]
    bob.post(path + "/cube/offer", params={"player_id": joined["player_id"]},
             json={"player": "BLACK"}).raise_for_status()
    restart()
    monkeypatch.setattr(main, "SNAPSHOTS", None)
    reply = alice.get("/social").json()["matches"][0]
    assert reply["action"] == "double" and reply["your_turn"]
    assert not bob.get("/social").json()["matches"][0]["your_turn"]
    assert alice.post(f"/lobbies/{code}/join").json()["player_id"] == room["player_id"]


def test_guest_rematch_is_private_opt_in_with_fresh_dice(restart):
    client = TestClient(main.app)
    room = client.post("/lobbies").json()
    other = client.post("/lobbies/" + room["lobby_code"] + "/join").json()
    path = "/games/" + other["game_id"]
    white, black = {"player_id": room["player_id"]}, {"player_id": other["player_id"]}
    rematch = path + "/rematch"
    assert client.get(rematch, params=white).status_code == 409
    resign(path, client, client, white, black)
    dice = {**client.post("/dice/commit").json(), "client_seed": "aa" * 32}
    sent = client.post(rematch, params=black, json={"action": "offer", "dice": dice}).raise_for_status().json()
    assert sent["status"] == "waiting" and not sent["by_turn"]
    assert client.get(rematch, params={"player_id": "outsider"}).status_code == 403
    assert client.get(rematch, params=white).json()["status"] == "invited"
    answer = {"lobby_code": sent["lobby_code"], "action": "accept", "guest_seed": "bb" * 32}
    assert client.post(rematch, params=black, json=answer).status_code == 403
    room_path = "/lobbies/" + sent["lobby_code"] + "/join"
    assert client.post(room_path, json=answer).status_code == 403
    accepted = client.post(rematch, params=white, json=answer).raise_for_status().json()
    assert accepted["status"] == "ready" and accepted["player_color"] == "BLACK"
    assert accepted["game_id"] != other["game_id"]
    assert client.post(rematch, params=white, json=answer).status_code == 409
    restart()
    host = client.get(rematch, params=black).raise_for_status().json()
    assert host["player_color"] == "WHITE"
    assert host["game_id"] == accepted["game_id"] and host["player_id"] != accepted["player_id"]
    fresh = client.get("/games/" + host["game_id"]).json()
    assert fresh["dice_proof"]["client_seed"] == "aa" * 32 + ":" + "bb" * 32
    assert not fresh["winner"] and fresh["players"] == {}
    assert client.post(room_path, json={"player_id": host["player_id"]}).json()["player_color"] == "WHITE"


def test_rated_rematch_can_be_accepted_in_friends_later(friends, restart):
    alice, bob = friends
    room = alice.post("/lobbies", json={"friend_id": profile(bob)["id"]}).json()
    other = bob.post("/lobbies/" + room["lobby_code"] + "/join").json()
    path = "/games/" + other["game_id"]
    white, black = {"player_id": room["player_id"]}, {"player_id": other["player_id"]}
    resign(path, alice, bob, white, black)
    assert not alice.get("/social").json()["matches"]
    assert bob.get("/social").json()["recent"][0]["score"] == 1
    dice = {**alice.post("/dice/commit").json(), "client_seed": "aa" * 32}
    alice.post(path + "/rematch", params=white, json={"action": "offer", "dice": dice}).raise_for_status()
    restart()
    code = bob.get("/social").json()["invites"][0]["lobby_code"]
    assert bob.post("/lobbies", json={"friend_id": profile(alice)["id"]}).status_code == 409
    joined = bob.post("/lobbies/" + code + "/join", json={"guest_seed": "bc" * 32}).raise_for_status().json()
    assert alice.get("/games/" + joined["game_id"]).json()["players"] == {
        "WHITE": profile(alice), "BLACK": profile(bob),
    }
    active = alice.get("/social").json()["matches"]
    assert active[0]["game_id"] == joined["game_id"]
    assert alice.get(path + "/rematch", params=white).json()["status"] == "ready"
    assert alice.get("/opponents").json()[0]["losses"] == 1
