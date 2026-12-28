"""Resignations settle one game without adding a checker or cube decision."""

from itertools import cycle

import pytest
from fastapi.testclient import TestClient

from backend.app import dice, main
from backend.app.domain import BoardState, PlayerColor, Point
from backend.app.engine import DummyEngine, GnuBgEngine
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
    monkeypatch.setattr(main, "_build_post_move_analysis", lambda **kwargs: None)
    monkeypatch.setattr(dice, "_pending", {})
    rolls = cycle([2, 1])
    monkeypatch.setattr(main, "randint", lambda a, b: next(rolls))


def resume(path):
    main.IN_MEMORY_GAMES.clear()
    main.GAME_MOVE_HISTORY.clear()
    main.ONLINE_GAME_SESSIONS.clear()
    return client.get(path).raise_for_status().json()


def play(path):
    turn = client.get(f"{path}/legal-moves").raise_for_status().json()["moves"][0]
    return client.post(f"{path}/move", json=turn).raise_for_status().json()


def offer(player, multiplier=1, game_number=1, turn_index=0):
    return dict(player=player, multiplier=multiplier, game_number=game_number, turn_index=turn_index)


def response(request, accept=True):
    return {**request, "player": BoardState.opponent(request["player"]), "accept": accept}


def test_one_point_computer_match_ends_immediately_even_with_backgammon_risk():
    game = client.post("/games", json={"mode": "VS_COMPUTER", "match_length": 1}).json()
    path = "/games/" + game["game_id"]
    assert client.post(f"{path}/resign/offer", json=offer(BLACK)).status_code == 403
    assert client.post(f"{path}/resign/offer", json=offer(WHITE, 2)).status_code == 400
    end = client.post(f"{path}/resign/offer", json=offer(WHITE)).raise_for_status().json()
    assert end["winner"] == BLACK and end["score"] == {WHITE: 0, BLACK: 1}
    assert end["current_dice_roll"] is None and end["resignation_offer"] is None
    assert end["turn_history"] == end["move_history"] == []
    assert end["resignations"] == [{**offer(WHITE), "points": 1, "dice_roll": game["current_dice_roll"]}]
    assert client.post(f"{path}/resign/offer", json=offer(WHITE)).status_code == 400
    assert resume(path)["score"] == end["score"]


@pytest.mark.parametrize("off,multiplier", [(1, 1), (0, 2)])
def test_computer_accepts_full_loss_at_current_cube_and_rejects_impossible_gammon(off, multiplier):
    state = client.post("/games", json={"mode": "VS_COMPUTER", "match_length": 7}).json()
    path = "/games/" + state["game_id"]
    game = main.IN_MEMORY_GAMES[state["game_id"]]
    game.cube_value, game.cube_owner = 2, BLACK
    board = game.board_state = BoardState.empty()
    board.points[5], board.points[23] = Point(WHITE, 15 - off), Point(BLACK, 1)
    board.borne_off_counts[WHITE], board.borne_off_counts[BLACK] = off, 14
    if off:
        assert client.post(f"{path}/resign/offer", json=offer(WHITE, 2)).status_code == 400
    else:
        declined = client.post(f"{path}/resign/offer", json=offer(WHITE))
        assert declined.status_code == 400 and "declined" in declined.json()["detail"].lower()
        assert game.resignation_offer is None and not game.resignations
        assert game.score_black == 0 and game.current_dice_roll is not None
    result = client.post(f"{path}/resign/offer", json=offer(WHITE, multiplier)).raise_for_status().json()
    assert result["score"] == {WHITE: 0, BLACK: 2 * multiplier}
    assert result["winner"] is None and result["resignation_offer"] is None
    assert result["cube_value"] == 1 and result["cube_owner"] is None
    assert result["board_state"] == state["board_state"]
    assert not game.cube_history


def test_local_pre_roll_gammon_after_take_locks_actions_then_starts_crawford():
    game = client.post("/games", json={"mode": "LOCAL", "match_length": 5}).json()
    path = "/games/" + game["game_id"]
    play(path)
    req = offer(BLACK, 2, turn_index=1)
    assert client.post(f"{path}/resign/offer", json=offer(WHITE, turn_index=1)).status_code == 400
    assert client.post(f"{path}/resign/offer", json=offer(BLACK, 2)).status_code == 409
    client.post(f"{path}/cube/offer", json={"player": BLACK}).raise_for_status()
    assert client.post(f"{path}/resign/offer", json=req).status_code == 400
    client.post(f"{path}/cube/respond", json={"player": WHITE, "action": "accept"}).raise_for_status()
    client.post(f"{path}/resign/offer", json=req).raise_for_status()
    assert client.post(f"{path}/roll").status_code == 400
    assert client.post(f"{path}/resign/offer", json=req).status_code == 400
    assert client.post(f"{path}/resign/respond", json={**response(req), "player": BLACK}).status_code == 400
    assert client.post(f"{path}/resign/respond", json={**response(req), "multiplier": 1}).status_code == 409
    end = client.post(f"{path}/resign/respond", json=response(req)).raise_for_status().json()
    assert end["resignations"] == [{**req, "points": 4, "dice_roll": None}]
    assert end["score"] == {WHITE: 4, BLACK: 0} and end["is_crawford"]
    assert end["cube_value"] == 1 and end["cube_owner"] is None
    assert end["opening_turns"] == [0, 1] and len(end["move_history"]) == 1
    assert len(main.IN_MEMORY_GAMES[game["game_id"]].cube_history) == 1
    # White can still concede during Crawford. This must not start another Crawford game.
    req = offer(WHITE, game_number=2, turn_index=1)
    client.post(f"{path}/resign/offer", json=req).raise_for_status()
    after = client.post(f"{path}/resign/respond", json=response(req)).raise_for_status().json()
    assert after["score"] == {WHITE: 4, BLACK: 1} and not after["is_crawford"]


def test_online_only_opponent_can_answer_and_decline_preserves_roll_across_restart():
    host = client.post("/lobbies", json={"match_length": 3}).json()
    guest = client.post(f"/lobbies/{host['lobby_code']}/join", json={}).json()
    path = "/games/" + guest["game_id"]
    white, black = {"player_id": host["player_id"]}, {"player_id": guest["player_id"]}
    before = client.get(path).raise_for_status().json()
    turn = client.get(f"{path}/legal-moves").raise_for_status().json()["moves"][0]
    req = offer(WHITE)
    assert client.post(f"{path}/resign/offer", json=req, params=black).status_code == 403
    pending = client.post(f"{path}/resign/offer", json=req, params=white).raise_for_status().json()
    assert req.items() <= pending["resignation_offer"].items()
    assert resume(path) == pending
    assert client.post(f"{path}/move", json=turn, params=white).status_code == 400
    assert client.post(f"{path}/resign/respond", json=response(req), params=white).status_code == 403
    decline = client.post(f"{path}/resign/respond", json=response(req, False), params=black)
    assert decline.raise_for_status().json() == before
    client.post(f"{path}/move", json=turn, params=white).raise_for_status()
    req = offer(BLACK, turn_index=1)
    client.post(f"{path}/resign/offer", json=req, params=black).raise_for_status()
    assert client.post(f"{path}/cube/offer", json={"player": BLACK}, params=black).status_code == 400
    result = client.post(f"{path}/resign/respond", json=response(req), params=white).raise_for_status().json()
    assert result["score"] == {WHITE: 1, BLACK: 0}
    assert resume(path) == result


def test_resigned_rolls_advance_verified_dice_without_inventing_checker_moves(monkeypatch):
    server = bytes(range(32)).hex()
    monkeypatch.setattr(dice, "token_hex", lambda size: server)
    ticket = {**client.post("/dice/commit").json(), "client_seed": "11" * 32}
    state = client.post("/games", json={"mode": "LOCAL", "match_length": 3, "dice": ticket}).json()
    path = "/games/" + state["game_id"]
    play(path)  # Black opens 4-3.
    rolled = client.post(f"{path}/roll").raise_for_status().json()["dice_roll"]
    assert rolled == {"die_1": 5, "die_2": 3}
    req = offer(WHITE, turn_index=1)
    client.post(f"{path}/resign/offer", json=req).raise_for_status()
    second = client.post(f"{path}/resign/respond", json=response(req)).raise_for_status().json()
    # Raw pair 2 is 5-5, so the next opening roll skips that tie.
    assert second["current_dice_roll"] == {"die_1": 6, "die_2": 5}
    assert second["opening_turns"] == second["dice_proof"]["openings"] == [0, 2]
    assert second["dice_proof"]["server_seed"] is None
    assert resume(path) == second
    assert client.post(f"{path}/resign/offer", json=req).status_code == 409
    # Resign on the new opening roll. Both games ended at checker index 1.
    next_req = offer(WHITE, game_number=2, turn_index=1)
    client.post(f"{path}/resign/offer", json=next_req).raise_for_status()
    assert client.post(f"{path}/resign/respond", json=response(req)).status_code == 409
    third = client.post(f"{path}/resign/respond", json=response(next_req)).raise_for_status().json()
    assert third["current_turn"] == BLACK and third["current_dice_roll"] == {"die_1": 5, "die_2": 3}
    assert third["opening_turns"] == third["dice_proof"]["openings"] == [0, 2, 3]
    assert [r["dice_roll"] for r in third["resignations"]] == [rolled, second["current_dice_roll"]]
    assert main.IN_MEMORY_GAMES[state["game_id"]].opening_turns == [0, 1, 1]
    play(path)
    req = offer(WHITE, game_number=3, turn_index=2)
    client.post(f"{path}/resign/offer", json=req).raise_for_status()
    end = client.post(f"{path}/resign/respond", json=response(req)).raise_for_status().json()
    assert end["winner"] == BLACK and end["score"] == {WHITE: 0, BLACK: 3}
    assert end["dice_proof"]["server_seed"] == server
    assert len(end["move_history"]) == len(end["turn_history"]) == 2
    assert resume(path) == end
    monkeypatch.setattr(GnuBgEngine, "is_available", staticmethod(lambda: False))
    luck = client.get(f"{path}/match-luck").raise_for_status().json()
    assert luck["games"] == 3 and luck["drops"] == 0
    assert [turn["before"] for turn in luck["turns"]] == [0.5, 0.5]
