"""End-to-end dice protocol checks using the same fixed vectors as the browser."""

import json

import pytest
from fastapi.testclient import TestClient

from backend.app import dice, main
from backend.app.engine import DummyEngine
from backend.app.snapshots import SnapshotStore


client = TestClient(main.app)
SERVER = bytes(range(32)).hex()
COMMITMENT = "630dcd2966c4336691125448bbb25b4ff412a49c732db2c8abc1b8581bd710dd"
HOST, GUEST = "11" * 32, "22" * 32


@pytest.fixture
def restart(tmp_path, monkeypatch):
    def reload():
        for state in ("IN_MEMORY_GAMES", "GAME_MOVE_HISTORY", "ONLINE_LOBBIES", "ONLINE_GAME_SESSIONS"):
            monkeypatch.setattr(main, state, {})
        monkeypatch.setattr(dice, "_pending", {})
        monkeypatch.setattr(main, "SNAPSHOTS", SnapshotStore(tmp_path / "matches.db"))

    monkeypatch.setattr(main, "ENGINE", DummyEngine())
    monkeypatch.setattr(main, "COMPUTER_RANKING_ENGINE", DummyEngine())
    reload()
    return reload


@pytest.fixture
def ticket(restart, monkeypatch):
    monkeypatch.setattr(dice, "token_hex", lambda size: SERVER)
    response = client.post("/dice/commit")
    assert response.json() == {"commitment": COMMITMENT}
    return {**response.json(), "client_seed": HOST}


def play(path, params=None):
    move = client.get(f"{path}/legal-moves").json()["moves"][0]
    result = client.post(f"{path}/move", json=move, params=params)
    assert result.status_code == 200
    assert SERVER not in result.text
    return result.json()


def test_ticket_used_once_across_games_and_lobbies(ticket):
    request = {"mode": "LOCAL", "dice": ticket}
    bad = {**request, "dice": {**ticket, "client_seed": "invalid"}}
    assert client.post("/games", json=bad).status_code == 422
    game = client.post("/games", json=request).json()
    assert game["dice_proof"] == {**ticket, "version": 1, "server_seed": None, "openings": [0]}
    assert SERVER not in json.dumps(game)
    # Opening ties 2-2 and 4-4 are discarded. White gets 3, Black gets 4.
    assert game["current_turn"] == "BLACK"
    assert game["current_dice_roll"] == {"die_1": 4, "die_2": 3}
    assert client.post("/games", json=request).status_code == 409
    assert client.post("/lobbies", json={"dice": ticket}).status_code == 409


def test_expired_ticket_never_silently_downgrades(ticket, monkeypatch):
    expired = dice.monotonic() + 3600
    monkeypatch.setattr(dice, "monotonic", lambda: expired)
    assert client.post("/games", json={"mode": "LOCAL", "dice": ticket}).status_code == 409


def test_expert_plays_committed_doubles_once_across_polls_and_restart(ticket, restart, monkeypatch):
    monkeypatch.setattr(main, "monotonic", lambda: now)
    now = 0.0
    request = {"mode": "VS_COMPUTER", "computer_difficulty": "EXPERT", "dice": ticket}
    path = "/games/" + client.post("/games", json=request).json()["game_id"]
    assert client.post(f"{path}/computer/step").json()["current_turn"] == "BLACK"
    now = 1.0
    assert client.post(f"{path}/computer/step").json()["current_turn"] == "WHITE"
    assert client.post(f"{path}/roll").json()["dice_roll"] == {"die_1": 5, "die_2": 3}
    assert client.post(f"{path}/roll").status_code == 400
    play(path)
    now = 2.0
    pair = {"die_1": 5, "die_2": 5}
    assert client.post(f"{path}/computer/step").json()["current_dice_roll"] == pair
    assert client.get(path).json()["current_dice_roll"] == pair
    restart()
    assert client.get(path).json()["current_dice_roll"] == pair
    now = 3.0
    after = client.post(f"{path}/computer/step").json()
    assert after["current_turn"] == "WHITE"
    assert after["last_computer_roll"] == pair
    assert [t["dice_roll"] for t in after["move_history"]] == [
        {"die_1": 4, "die_2": 3}, {"die_1": 5, "die_2": 3}, pair,
    ]
    assert SERVER not in json.dumps(after)


def test_new_game_uses_next_index_and_rerolls_an_opening_tie(ticket, restart):
    game = client.post("/games", json={"mode": "LOCAL", "match_length": 3, "dice": ticket}).json()
    path = "/games/" + game["game_id"]
    play(path)
    client.post(f"{path}/roll").raise_for_status()
    play(path)
    client.post(f"{path}/cube/offer", json={"player": "BLACK"}).raise_for_status()
    dropped = client.post(f"{path}/cube/respond", json={"player": "WHITE", "action": "reject"}).json()
    assert dropped["score"] == {"WHITE": 0, "BLACK": 1}
    # Same third pair as Expert above, but tied 5-5 becomes a new 6-5 roll-off.
    assert dropped["current_turn"] == "WHITE"
    assert dropped["current_dice_roll"] == {"die_1": 6, "die_2": 5}
    assert dropped["opening_turns"] == dropped["dice_proof"]["openings"] == [0, 2]
    assert SERVER not in json.dumps(dropped)
    restart()
    assert client.get(path).json() == dropped


def test_online_seed_order_and_websocket_reveal_only_after_match_drop(ticket, restart):
    host = client.post("/lobbies", json={"dice": ticket}).json()
    lobby = "/lobbies/" + host["lobby_code"]
    restart()
    status = client.get(lobby)
    assert status.json()["dice"] == ticket and SERVER not in status.text
    assert client.post(f"{lobby}/join", json={}).status_code == 409
    guest = client.post(f"{lobby}/join", json={"guest_seed": GUEST}).json()
    path = "/games/" + guest["game_id"]
    white, black = {"player_id": host["player_id"]}, {"player_id": guest["player_id"]}
    restart()
    with client.websocket_connect("/ws" + path) as socket:
        initial = socket.receive_json()["game"]
        assert initial["current_turn"] == "BLACK"
        assert initial["current_dice_roll"] == {"die_1": 5, "die_2": 2}
        proof = {**ticket, "client_seed": HOST + ":" + GUEST, "version": 1, "server_seed": None, "openings": [0]}
        assert initial["dice_proof"] == proof and SERVER not in json.dumps(initial)
        play(path, black)
        assert SERVER not in json.dumps(socket.receive_json())
        client.post(f"{path}/cube/offer", params=white, json={"player": "WHITE"}).raise_for_status()
        assert SERVER not in json.dumps(socket.receive_json())
        result = client.post(f"{path}/cube/respond", params=black, json={"player": "BLACK", "action": "reject"}).json()
        assert result["winner"] == "WHITE"
        assert result["dice_proof"] == {**proof, "server_seed": SERVER}
        assert socket.receive_json()["game"] == result
    restart()
    assert client.get(path).json() == result


def test_pre_verification_snapshot_remains_playable_without_a_proof(restart):
    game = client.post("/games", json={"mode": "LOCAL"}).json()
    key = "game:" + game["game_id"]
    old = json.loads(main.SNAPSHOTS.load(key))
    del old[0]["dice_sequence"], old[0]["opening_turns"]
    main.SNAPSHOTS.save({key: json.dumps(old).encode()})
    restart()
    assert play("/games/" + game["game_id"])["dice_proof"] is None
