"""The review log must capture cube choices without creating checker turns."""

import json
from itertools import chain, cycle

import pytest
from fastapi.testclient import TestClient

from backend.app import cube_review, main
from backend.app.cube import CubeEvaluation
from backend.app.domain import CubeDecision, PlayerColor
from backend.app.engine import DummyEngine
from backend.app.snapshots import SnapshotStore


client = TestClient(main.app)
WHITE, BLACK = PlayerColor.WHITE, PlayerColor.BLACK


@pytest.fixture(autouse=True)
def games(monkeypatch, tmp_path):
    for name in ("IN_MEMORY_GAMES", "GAME_MOVE_HISTORY", "ONLINE_GAME_SESSIONS", "ONLINE_LOBBIES"):
        monkeypatch.setattr(main, name, {})
    monkeypatch.setattr(main, "SNAPSHOTS", SnapshotStore(tmp_path / "matches.db"))
    monkeypatch.setattr(main, "ENGINE", DummyEngine())
    monkeypatch.setattr(main, "COMPUTER_RANKING_ENGINE", DummyEngine())
    dice = cycle([2, 1])
    monkeypatch.setattr(main, "randint", lambda a, b: next(dice))


def resume(game_id):
    main.IN_MEMORY_GAMES.clear()
    main.GAME_MOVE_HISTORY.clear()
    return main._get_game_or_404(game_id)


def play(path, params=None):
    move = client.get(f"{path}/legal-moves").json()["moves"][0]
    return client.post(f"{path}/move", params=params, json=move).raise_for_status().json()


def test_completed_match_reviews_the_actual_pre_roll_positions_after_restart(monkeypatch):
    # White opens 2-1. Black rolls instead of doubling and then passes White's
    # cube. In game two White opens 6-1, takes Black's cube and wins the race.
    dice = chain([2, 1, 2, 1, 6, 1], cycle([5, 2, 4, 4]))
    monkeypatch.setattr(main, "randint", lambda a, b: next(dice))
    monkeypatch.setattr(main, "_build_post_move_analysis", lambda **kwargs: None)
    game_id = client.post("/games", json={"mode": "LOCAL", "match_length": 3}).json()["game_id"]
    path = f"/games/{game_id}"
    first = play(path)
    client.post(f"{path}/roll").raise_for_status()
    second = play(path)
    client.post(f"{path}/cube/offer", json={"player": WHITE}).raise_for_status()
    client.post(f"{path}/cube/respond", json={"player": BLACK, "action": "reject"}).raise_for_status()
    third = play(path)
    client.post(f"{path}/cube/offer", json={"player": BLACK}).raise_for_status()
    client.post(f"{path}/cube/respond", json={"player": WHITE, "action": "accept"}).raise_for_status()
    for _ in range(30):
        client.post(f"{path}/roll").raise_for_status()
        if play(path)["winner"]:
            break
    assert resume(game_id).winner == WHITE

    monkeypatch.setattr(cube_review, "evaluate_cube", lambda position: CubeEvaluation(
        double=True, take=True, too_good=False, source="gnu",
        no_double=0.55, double_take=0.60, double_pass=0.70,
    ))
    review = client.get(f"{path}/cube-review").raise_for_status().json()
    assert review["total"] == 3 and not review["partial"]
    roll, double, drop, offer, take = review["decisions"]
    assert [(d["player"], d["action"], d["verdict"]) for d in review["decisions"]] == [
        (BLACK, "roll", "error"), (WHITE, "double", "correct"), (BLACK, "pass", "error"),
        (BLACK, "double", "correct"), (WHITE, "take", "correct"),
    ]
    assert roll["recommended"] == "double" and drop["recommended"] == "take"
    assert roll["board_before"] == first["board_state"]
    # The next checker turn after the pass belongs to a different game.
    assert double["board_before"] == drop["board_before"] == second["board_state"]
    assert drop["turn_index"] == 2 and drop["game_number"] == 1
    assert drop["score"] == second["score"] == {"WHITE": 0, "BLACK": 0}
    assert offer["board_before"] == take["board_before"] == third["board_state"]
    assert take["turn_index"] == 3 and take["game_number"] == 2
    assert take["score"] == third["score"] == {"WHITE": 1, "BLACK": 0}
    assert take["cube_value"] == 1 and take["cube_owner"] is None


def test_online_take_then_redouble_pass_preserves_both_boards_and_next_game():
    host = client.post("/lobbies", json={"match_length": 5}).json()
    guest = client.post(f"/lobbies/{host['lobby_code']}/join", json={}).json()
    game_id = guest["game_id"]
    path = f"/games/{game_id}"
    white, black = {"player_id": host["player_id"]}, {"player_id": guest["player_id"]}
    play(path, white)
    before = main.IN_MEMORY_GAMES[game_id].board_state.copy()
    client.post(f"{path}/cube/offer", params=black, json={"player": BLACK}).raise_for_status()
    assert resume(game_id).cube_history == []
    take = {"player": WHITE, "action": "accept"}
    assert client.post(f"{path}/cube/respond", params=black, json=take).status_code == 403
    client.post(f"{path}/cube/respond", params=white, json=take).raise_for_status()
    assert client.post(f"{path}/cube/respond", params=white, json=take).status_code == 400
    client.post(f"{path}/roll", params=black).raise_for_status()
    play(path, black)
    game = main.IN_MEMORY_GAMES[game_id]
    assert game.cube_history == [CubeDecision(BLACK, 1, 1, before, 0, 0, 1, None, "take")]
    after = game.board_state.copy()
    client.post(f"{path}/cube/offer", params=white, json={"player": WHITE}).raise_for_status()
    drop = client.post(f"{path}/cube/respond", params=black, json={"player": BLACK, "action": "reject"})
    assert drop.json()["score"] == {"WHITE": 2, "BLACK": 0}
    assert "cube_history" not in drop.json()
    game = resume(game_id)
    assert game.cube_history_complete
    assert len(game.turn_history) == len(main.GAME_MOVE_HISTORY[game_id]) == 2
    assert game.cube_history[-1] == CubeDecision(WHITE, 2, 1, after, 0, 0, 2, WHITE, "pass")
    assert game.opening_turns == [0, 2]
    play(path, white)
    client.post(f"{path}/roll", params=black).raise_for_status()
    assert client.post(f"{path}/roll", params=black).status_code == 400
    assert len(game.cube_history) == 3
    assert game.cube_history[-1] == CubeDecision(BLACK, 3, 2, game.board_state, 2, 0, 1, None, None)


@pytest.mark.parametrize("action", ["offer", "roll"])
def test_computer_choice_recorded_once_even_when_polled(monkeypatch, action):
    monkeypatch.setattr(main, "decide_cube", lambda game: action)
    monkeypatch.setattr(main, "monotonic", lambda: 0.0)
    game_id = client.post("/games", json={"mode": "VS_COMPUTER", "match_length": 5}).json()["game_id"]
    path = f"/games/{game_id}"
    play(path)
    game = main.IN_MEMORY_GAMES[game_id]
    client.post(f"{path}/computer/step").raise_for_status()
    if action == "offer":
        assert not game.cube_history
        client.post(f"{path}/cube/respond", json={"player": WHITE, "action": "accept"}).raise_for_status()
    client.get(path).raise_for_status()
    client.post(f"{path}/computer/step").raise_for_status()
    response = "take" if action == "offer" else None
    assert resume(game_id).cube_history == [
        CubeDecision(BLACK, 1, 1, game.board_state, 0, 0, 1, None, response),
    ]


@pytest.mark.parametrize("blocked", ["one_point", "crawford", "dead", "opponent_owns"])
def test_blocked_cube_never_creates_a_no_double_decision(blocked):
    game_id = client.post("/games", json={"mode": "LOCAL", "match_length": 5}).json()["game_id"]
    path = f"/games/{game_id}"
    play(path)
    game = main.IN_MEMORY_GAMES[game_id]
    if blocked == "one_point":
        game.match_length = 1
    elif blocked == "crawford":
        game.score_white, game.is_crawford = 4, True
    elif blocked == "dead":
        game.score_black = 4
    else:
        game.cube_owner, game.cube_value = WHITE, 2
    assert client.post(f"{path}/cube/offer", json={"player": BLACK}).status_code == 400
    client.post(f"{path}/roll").raise_for_status()
    assert not game.cube_history


def test_legacy_match_keeps_only_new_choices_and_marks_partial_after_resume():
    game_id = client.post("/games", json={"mode": "LOCAL", "match_length": 5}).json()["game_id"]
    path = f"/games/{game_id}"
    play(path)
    client.post(f"{path}/roll").raise_for_status()
    play(path)
    key = f"game:{game_id}"
    saved = json.loads(main.SNAPSHOTS.load(key))
    del saved[0]["cube_history"], saved[0]["cube_history_complete"]
    main.SNAPSHOTS.save({key: json.dumps(saved).encode()})
    game = resume(game_id)
    assert not game.cube_history_complete and game.cube_history == []
    client.post(f"{path}/roll").raise_for_status()
    game = resume(game_id)
    assert not game.cube_history_complete
    assert game.cube_history == [CubeDecision(WHITE, 2, 1, game.board_state, 0, 0, 1, None, None)]
