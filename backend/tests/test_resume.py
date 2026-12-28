"""Exercise the first request after a sleeping game server starts up again."""

import json

import pytest
from fastapi.testclient import TestClient

from backend.app import main
from backend.app.domain import BoardState, PlayerColor, Point
from backend.app.snapshots import SnapshotStore


client = TestClient(main.app)
WHITE_OPENING = {
    "player": "WHITE",
    "dice_roll": {"die_1": 2, "die_2": 1},
    "moves": [{"from_point": 24, "to_point": 23}, {"from_point": 23, "to_point": 21}],
}


@pytest.fixture
def restart(tmp_path, monkeypatch):
    database = tmp_path / "matches.db"

    def reload_server():
        for name in (
            "IN_MEMORY_GAMES",
            "GAME_MOVE_HISTORY",
            "ONLINE_LOBBIES",
            "ONLINE_GAME_SESSIONS",
        ):
            monkeypatch.setattr(main, name, {})
        monkeypatch.setattr(main, "SNAPSHOTS", SnapshotStore(database))

    def analyze(*, your_move, **kwargs):
        move = main._serialize_turn_move(your_move)
        return main.PostMoveAnalysisResponse(
            best_move=move,
            your_move=move,
            best_equity=0.15,
            your_equity=0.15,
            equity_loss=0,
            classification=main.MoveQualityClass.GOOD,
        )

    dice = iter([2, 1, 4, 5])
    monkeypatch.setattr(main, "randint", lambda a, b: next(dice))
    monkeypatch.setattr(main, "_build_post_move_analysis", analyze)
    reload_server()
    return reload_server


def test_local_match_keeps_opening_review_and_next_roll(restart):
    created = client.post("/games", json={"mode": "LOCAL", "match_length": 5}).json()
    path = f"/games/{created['game_id']}"
    restart()
    assert client.get(path).json() == created

    played = client.post(f"{path}/move", json=WHITE_OPENING)
    assert played.status_code == 200
    turn = played.json()
    assert turn["move_history"][0]["analysis_result"] == turn["post_move_analysis"]
    restart()
    restored = client.get(path).json()
    assert restored["move_history"] == turn["move_history"]
    assert restored["turn_history"] == turn["turn_history"]
    assert restored["board_state"] == turn["board_state"]
    assert restored["current_turn"] == "BLACK"

    rolled = client.post(f"{path}/roll").json()
    assert rolled["dice_roll"] == {"die_1": 4, "die_2": 5}
    restart()
    assert client.post(f"{path}/roll").status_code == 400
    assert client.get(path).json()["current_dice_roll"] == rolled["dice_roll"]


def test_online_lobby_players_cube_and_socket_survive_restart(restart):
    host = client.post("/lobbies", json={"match_length": 3}).json()
    lobby = f"/lobbies/{host['lobby_code']}"
    restart()
    guest = client.post(f"{lobby}/join", json={}).json()
    game_id = guest["game_id"]
    path = f"/games/{game_id}"
    white = {"player_id": host["player_id"]}
    black = {"player_id": guest["player_id"]}

    restart()
    assert client.get(lobby).json()["game_id"] == game_id
    assert client.post(f"{lobby}/join", json=white).json()["game_id"] == game_id
    assert client.post(f"{lobby}/join", json=black).json() == guest
    assert client.post(f"{lobby}/join", json={}).status_code == 409
    assert client.post(f"{path}/move", params=white, json=WHITE_OPENING).status_code == 200

    restart()
    offer = {"player": "BLACK"}
    assert client.post(f"{path}/cube/offer", params=white, json=offer).status_code == 403
    assert client.post(f"{path}/cube/offer", params=black, json=offer).status_code == 200
    restart()
    # A reconnected socket may arrive before any HTTP request for this game.
    with client.websocket_connect(f"/ws{path}") as socket:
        pending = socket.receive_json()["game"]
        assert pending["cube_offered_by"] == "BLACK"
        assert pending["match_length"] == 3
        accept = {"player": "WHITE", "action": "accept"}
        assert client.post(f"{path}/cube/respond", params=black, json=accept).status_code == 403
        assert client.post(f"{path}/cube/respond", params=white, json=accept).status_code == 200
        assert socket.receive_json()["game"]["cube_value"] == 2
    restart()
    restored = client.get(path).json()
    assert restored["cube_owner"] == "WHITE"
    assert restored["cube_value"] == 2
    assert restored["cube_offered_by"] is None


@pytest.mark.parametrize("legacy_snapshot", [False, True])
def test_redouble_drop_starts_one_crawford_game_across_restarts(restart, monkeypatch, legacy_snapshot):
    # White opens all three games with 2-1. Black rolls 4-5 in the first two.
    dice = iter([2, 1, 4, 5, 2, 1, 4, 5, 2, 1])
    monkeypatch.setattr(main, "randint", lambda a, b: next(dice))
    created = client.post("/games", json={"mode": "LOCAL", "match_length": 3}).json()
    path = f"/games/{created['game_id']}"

    def resume():
        if legacy_snapshot:
            # Old saves have scores and historical match contexts, but no Crawford flags.
            key = "game:" + created["game_id"]
            saved = json.loads(main.SNAPSHOTS.load(key))
            del saved[0]["is_crawford"], saved[0]["crawford_used"]
            main.SNAPSHOTS.save({key: json.dumps(saved).encode()})
        restart()

    assert client.post(f"{path}/move", json=WHITE_OPENING).json()["cube_block_reason"] is None
    client.post(f"{path}/cube/offer", json={"player": "BLACK"}).raise_for_status()
    assert client.post(f"{path}/roll").status_code == 400
    taken = client.post(f"{path}/cube/respond", json={"player": "WHITE", "action": "accept"}).json()
    assert taken["cube_owner"] == "WHITE" and taken["cube_value"] == 2
    client.post(f"{path}/roll").raise_for_status()
    move = client.get(f"{path}/legal-moves").json()["moves"][0]
    assert client.post(f"{path}/move", json=move).json()["cube_block_reason"] is None
    client.post(f"{path}/cube/offer", json={"player": "WHITE"}).raise_for_status()
    dropped = client.post(f"{path}/cube/respond", json={"player": "BLACK", "action": "reject"}).json()
    assert dropped["score"] == {"WHITE": 2, "BLACK": 0}
    assert dropped["cube_owner"] is None and dropped["cube_value"] == 1
    assert dropped["is_crawford"] is True
    resume()
    assert client.get(path).json() == dropped
    crawford = client.post(f"{path}/move", json=WHITE_OPENING).json()
    assert "Crawford" in crawford["cube_block_reason"]
    assert client.post(f"{path}/cube/offer", json={"player": "BLACK"}).status_code == 400

    # Black wins a single in Crawford. Only the trailer can now double.
    board = BoardState.empty()
    board.points[0], board.points[23] = Point(PlayerColor.WHITE, 1), Point(PlayerColor.BLACK, 1)
    board.borne_off_counts.update({PlayerColor.WHITE: 14, PlayerColor.BLACK: 14})
    main.IN_MEMORY_GAMES[created["game_id"]].board_state = board
    roll = client.post(f"{path}/roll").json()["dice_roll"]
    won = client.post(f"{path}/move", json={
        "player": "BLACK", "dice_roll": roll, "moves": [{"from_point": 24, "to_borne_off": True}],
    }).json()
    assert won["score"] == {"WHITE": 2, "BLACK": 1}
    assert won["is_crawford"] is False
    resume()
    after = client.post(f"{path}/move", json=WHITE_OPENING).json()
    assert after["is_crawford"] is False and after["cube_block_reason"] is None
    assert client.post(f"{path}/cube/offer", json={"player": "BLACK"}).status_code == 200


@pytest.mark.parametrize("trigger", ["", "/legal-moves", "/computer/step"])
def test_pending_computer_turn_resumes_once_with_new_clock(restart, monkeypatch, trigger):
    dice = iter([1, 2])  # Black starts.
    monkeypatch.setattr(main, "randint", lambda a, b: next(dice))
    monkeypatch.setattr(main, "monotonic", lambda: 50_000.0)
    monkeypatch.setattr(main, "choices", lambda options, **kwargs: options[:1])
    game_id = client.post("/games", json={"mode": "VS_COMPUTER"}).json()["game_id"]
    path = f"/games/{game_id}"
    request = client.post if trigger == "/computer/step" else client.get
    assert request(path + trigger).status_code == 200
    game = main.IN_MEMORY_GAMES[game_id]
    assert game.computer_turn_phase == main.ComputerTurnPhase.THINKING
    assert game.pending_computer_turn is not None
    expected = main._serialize_turn_move(game.pending_computer_turn).model_dump(mode="json")

    # A monotonic deadline from the old host must not stall the new process.
    monkeypatch.setattr(main, "monotonic", lambda: 1.0)
    monkeypatch.setattr(
        main, "choices", lambda *a, **kw: pytest.fail("Computer reranked a pending turn")
    )
    restart()
    played = client.post(f"{path}/computer/step").json()
    if played["current_turn"] == "BLACK":
        monkeypatch.setattr(main, "monotonic", lambda: 2.0)
        played = client.post(f"{path}/computer/step").json()
    assert played["current_turn"] == "WHITE"
    assert played["turn_history"] == [expected]
    restart()
    restored = client.get(path).json()
    assert restored["turn_number"] == 2
    assert restored["turn_history"] == [expected]
    assert restored["move_history"][0]["move_played"] == expected
    assert restored["move_history"][0]["analysis_result"]["your_move"] == expected
    assert restored["move_history"] == played["move_history"]
    assert restored["board_state"] == played["board_state"]
