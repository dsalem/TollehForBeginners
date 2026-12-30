from itertools import combinations_with_replacement

import pytest
from fastapi.testclient import TestClient

from backend.app import main
from backend.app.domain import BoardState, DiceRoll, GameMode, GameState, PlayerColor, Point, Resignation
from backend.app.engine import DummyEngine
from backend.app.shots import hit_risk


WHITE, BLACK = PlayerColor.WHITE, PlayerColor.BLACK
client = TestClient(main.app)


def board_with(white, black, *, bars=(0, 0)):
    board = BoardState.empty()
    for player, points, bar in ((WHITE, white, bars[0]), (BLACK, black, bars[1])):
        board.borne_off_counts[player] = 15 - bar - sum(points.values())
        board.bar_counts[player] = bar
        for point, count in points.items():
            board.points[point - 1] = Point(player, count)
    return board


def payload(board, dice=(3, 1)):
    return {
        "board_state": main._serialize_board_state(board).model_dump(mode="json"),
        "player": "WHITE", "dice_roll": {"die_1": dice[0], "die_2": dice[1]},
    }


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    monkeypatch.setattr(main, "ENGINE", DummyEngine())
    monkeypatch.setattr(main, "IN_MEMORY_GAMES", {})
    monkeypatch.setattr(main, "GAME_MOVE_HISTORY", {})
    monkeypatch.setattr(main, "SNAPSHOTS", None)


def test_practice_accepts_equivalent_orders_and_leaves_no_match():
    body = payload(BoardState.initial())
    result = client.post("/practice/position", json=body).json()
    assert result["feedback"] is None
    for a, b in [(8, 6), (6, 8)]:
        assert [[a, 5], [b, 5]] in result["sequences"]
        moves = [{"from_point": i, "to_point": 5} for i in (a, b)]
        feedback = client.post("/practice/position", json={**body, "moves": moves}).json()["feedback"]
        assert feedback["classification"] == "GOOD"
        assert feedback["choice_count"] == len(result["analysis"]["candidates"])
        assert "point 5" in feedback["explanation"]["best_reasons"][0]
        assert feedback["your_risk"]["hit_count"] == feedback["best_risk"]["hit_count"] == 0
    assert main.IN_MEMORY_GAMES == main.GAME_MOVE_HISTORY == {}


def test_risk_allows_partial_play_but_grading_requires_complete_legal_sequence():
    body = payload(BoardState.initial())
    body["moves"] = [{"from_point": 8, "to_point": 5}]
    risk = client.post("/practice/risk", json=body).json()
    assert risk["contact"] and risk["hit_count"] > 0
    assert risk["points"] == [{"point": 5, "count": risk["hit_count"]}]
    assert client.post("/practice/position", json=body).status_code == 422
    body["moves"] = [{"from_point": 8, "to_point": 1}]
    assert client.post("/practice/risk", json=body).status_code == 422
    assert client.post("/practice/position", json=body).status_code == 422


@pytest.mark.parametrize("change", [
    {"score": {"WHITE": 1, "BLACK": 0}},
    {"cube_value": 3},
    {"moves": [{}] * 5},
    {"dice_roll": {"die_1": 0, "die_2": 1}},
    {"moves": [{"from_point": 8, "from_bar": True, "to_point": 5}]},
    {"board_state": payload(board_with({1: 16}, {22: 3}))["board_state"]},
    {"board_state": payload(board_with({}, {22: 3}))["board_state"]},
])
def test_invalid_practice_positions_are_rejected_before_evaluation(change):
    assert client.post("/practice/position", json={**payload(BoardState.initial()), **change}).status_code == 422


def test_small_bearoff_never_penalizes_equivalent_finishes_or_warns_about_hits():
    board = board_with({1: 2, 5: 1}, {20: 3})
    body = payload(board, (1, 1))
    body["moves"] = [{"from_point": 1, "to_borne_off": True}] + [
        {"from_point": i, "to_point": i - 1} for i in (5, 4, 3)
    ]
    feedback = client.post("/practice/position", json=body).json()["feedback"]
    # Black finishes first only on double 5 or 6. All White replies finish.
    assert feedback["your_win_probability"] == pytest.approx(34 / 36)
    assert feedback["equity_loss"] == 0
    assert feedback["classification"] == "GOOD"
    assert not feedback["your_risk"]["contact"]
    assert "Every roll" in feedback["explanation"]["best_reasons"][0]
    assert feedback["explanation"]["your_drawbacks"] == []


@pytest.mark.parametrize("board,defender", [
    (board_with({5: 1, 8: 1}, {1: 2, 4: 2}), WHITE),
    (board_with({9: 2, 14: 1}, {3: 1, 8: 1, 16: 2}), BLACK),
    (board_with({1: 1, 2: 2, 3: 1, 6: 2}, {8: 2}, bars=(0, 1)), WHITE),
    (board_with({1: 1, 3: 2, 6: 1}, {2: 1, 5: 1, 7: 1}), BLACK),
    (board_with({1: 1, 5: 1}, {20: 1}), WHITE),
])
def test_hit_risk_matches_legal_turn_generator_for_all_rolls(board, defender):
    counts = {}
    total = 0
    for low, high in combinations_with_replacement(range(1, 7), 2):
        weight = 1 if low == high else 2
        targets = set()
        for turn in board.generate_legal_turn_moves(board.opponent(defender), DiceRoll(low, high)):
            for move in turn.moves:
                if move.to_point and board.get_point(move.to_point).owner == defender:
                    targets.add(move.to_point)
        if targets:
            total += weight
            for point in targets:
                counts[point] = counts.get(point, 0) + weight
    risk = hit_risk(board, defender)
    assert total == risk.hit_count
    assert counts == {shot.point: shot.count for shot in risk.points}


def test_game_recap_keeps_final_board_and_includes_pass_and_resignation():
    game = GameState.new_game("match", GameMode.LOCAL, match_length=5)
    main.IN_MEMORY_GAMES[game.game_id] = game
    game.board_state = board_with({1: 1}, {23: 2})
    game.current_dice_roll = DiceRoll(2, 1)
    response = client.post("/games/match/move", json={
        "player": "WHITE", "dice_roll": {"die_1": 2, "die_2": 1},
        "moves": [{"from_point": 1, "to_borne_off": True}],
    }).json()
    entry = response["move_history"][0]
    assert entry["board_after"]["borne_off_counts"]["WHITE"] == 15
    assert response["board_state"]["borne_off_counts"]["WHITE"] == 0
    assert entry["score_after"] == {"WHITE": 1, "BLACK": 0}
    assert entry["points_won"] == entry["game_number"] == 1
    assert entry["game_winner"] == "WHITE"
    game.current_dice_roll = None
    game.current_turn = game.cube_offered_by = BLACK
    main._resolve_cube(game, "reject")
    main._accept_resignation(game, Resignation(BLACK, 2, 2, 1, 3, game.current_dice_roll))
    results = main._serialize_game_state(game).game_results
    assert [result.reason for result in results] == ["single", "pass", "resignation"]
    assert results[-1].score_after == main.ScoreResponse(WHITE=3, BLACK=1)
    # Matches saved by the older server can contain the new opening board here.
    main.GAME_MOVE_HISTORY["match"][0].board_after = BoardState.initial()
    restored = main._serialize_game_state(game)
    assert restored.game_results == results
    assert restored.move_history[0].board_after.borne_off_counts[WHITE] == 15
