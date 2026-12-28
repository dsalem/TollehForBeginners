"""Exercise the first request after a sleeping game server starts up again."""

import pytest
from fastapi.testclient import TestClient

from backend.app import main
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
