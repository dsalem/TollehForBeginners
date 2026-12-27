import pytest
from fastapi.testclient import TestClient

from backend.app import main
from backend.app.domain import BoardState, DiceRoll, PlayerColor, Point
from backend.app.luck import _positions, analyze_luck


WHITE, BLACK = PlayerColor.WHITE, PlayerColor.BLACK


def _event(result, kind):
    return next(event for event in result.events if event.kind == kind)


def _race(player):
    board = BoardState.empty()
    opponent = board.opponent(player)
    board.points[5 if player == WHITE else 18] = Point(player, 4)
    board.points[23 if player == WHITE else 0] = Point(opponent, 1)
    board.borne_off_counts.update({player: 11, opponent: 14})
    return board


@pytest.mark.parametrize("player", [WHITE, BLACK])
@pytest.mark.parametrize("dice", [DiceRoll(6, 6), DiceRoll(6, 5)])
def test_four_on_the_six_point_need_double_sixes(player, dice):
    board = _race(player)
    signature = board.signature()
    move = board.generate_legal_turn_moves(player, dice)[0]
    result = analyze_luck(board, player, dice, move)
    assert board.signature() == signature
    win = _event(result, "win")
    assert result.total == 36 and not result.opening
    assert win.count == 1
    assert win.available == win.played == dice.is_double
    if not dice.is_double:
        assert _event(result, "bear_off").played


def _bar_position():
    board = BoardState.empty()
    board.bar_counts[BLACK] = 1
    board.borne_off_counts.update({BLACK: 14, WHITE: 3})
    # Black must enter with a six. A subsequent one hits a second blot.
    board.points[:5] = [Point(WHITE, 2) for _ in range(5)]
    board.points[5:7] = [Point(WHITE, 1), Point(WHITE, 1)]
    return board


def test_two_blot_hits_count_rolls_including_a_hit_and_run():
    board = _bar_position()
    dice = DiceRoll(6, 1)
    move = board.generate_legal_turn_moves(BLACK, dice)[0]
    result = analyze_luck(board, BLACK, dice, move)
    assert _event(result, "enter").count == 11
    assert _event(result, "hits").count == 2
    assert {
        event.label: event.count
        for event in result.events if event.kind == "hit_point" and event.played and event.available
    } == {"Hit on point 6": 11, "Hit on point 7": 2}


def test_failed_bar_entry_counts_forced_pass_and_missed_opportunity():
    board = _bar_position()
    dice = DiceRoll(5, 2)
    move = board.generate_legal_turn_moves(BLACK, dice)[0]
    result = analyze_luck(board, BLACK, dice, move)
    passed = _event(result, "pass")
    assert passed.count == 25 and passed.available and passed.played
    entry = _event(result, "enter")
    assert entry.count == 11 and not entry.available and not entry.played


def test_high_die_rule_prevents_hit_when_only_one_die_can_be_used():
    board = BoardState.empty()
    board.bar_counts[WHITE] = 1
    board.borne_off_counts.update({WHITE: 14, BLACK: 12})
    board.points[13] = Point(BLACK, 2)
    board.points[19] = Point(BLACK, 1)
    dice = DiceRoll(5, 6)
    move = board.generate_legal_turn_moves(WHITE, dice)[0]
    hit = _event(analyze_luck(board, WHITE, dice, move), "hit")
    assert not hit.available and not hit.played


def test_legal_hit_declined_is_separate_from_roll_luck():
    board = BoardState.empty()
    board.points[5] = Point(WHITE, 15)
    board.points[4] = Point(BLACK, 1)
    board.points[23] = Point(BLACK, 14)
    dice = DiceRoll(4, 1)
    # Use both dice on one checker, taking the four first to avoid the hit.
    move = next(
        turn for turn in board.generate_legal_turn_moves(WHITE, dice)
        if not any(step.to_point == 5 for step in turn.moves)
    )
    hit = _event(analyze_luck(board, WHITE, dice, move), "hit")
    assert hit.count == 11 and hit.available and not hit.played


def test_opening_three_one_makes_the_five_point_without_counting_tied_rolls():
    board = BoardState.initial()
    dice = DiceRoll(3, 1)
    move = next(
        turn for turn in board.generate_legal_turn_moves(WHITE, dice)
        if all(step.to_point == 5 for step in turn.moves)
    )
    result = analyze_luck(board, WHITE, dice, move, opening=True)
    assert result.opening and result.total == 30
    made = _event(result, "make_point")
    assert made.label == "Make point 5" and made.count == 2
    assert made.available and made.played
    assert _event(result, "advance").count == 28


@pytest.mark.parametrize("board", [BoardState.initial(), _race(BLACK), _bar_position()])
def test_pruning_equivalent_double_paths_matches_full_turn_generator(board):
    for face in range(1, 7):
        dice = DiceRoll(face, face)
        expected = set()
        for turn in board.generate_legal_turn_moves(BLACK, dice):
            final = board.copy()
            for step in turn.moves:
                final.apply_single_checker_move(step)
            expected.add(final.signature())
        assert {pos.signature() for pos in _positions(board, BLACK, dice)} == expected


def test_luck_endpoint_analyzes_completed_turn_without_changing_the_game(monkeypatch):
    monkeypatch.setattr(main, "IN_MEMORY_GAMES", {})
    monkeypatch.setattr(main, "GAME_MOVE_HISTORY", {})
    monkeypatch.setattr(main, "SNAPSHOTS", None)
    monkeypatch.setattr(main, "_build_post_move_analysis", lambda **kwargs: None)
    dice = iter([3, 1])
    monkeypatch.setattr(main, "randint", lambda a, b: next(dice))
    client = TestClient(main.app)
    game = client.post("/games", json={"mode": "LOCAL"}).json()
    path = f"/games/{game['game_id']}"
    assert client.get(f"{path}/luck/0").status_code == 404
    played = client.post(f"{path}/move", json={
        "player": "WHITE",
        "dice_roll": game["current_dice_roll"],
        "moves": [{"from_point": 8, "to_point": 5}, {"from_point": 6, "to_point": 5}],
    })
    assert played.status_code == 200
    result = client.get(f"{path}/luck/0").json()
    assert result["total"] == 30 and result["opening"]
    assert {
        "kind": "make_point", "label": "Make point 5",
        "count": 2, "available": True, "played": True,
    } in result["events"]
    assert client.get(f"{path}/luck/-1").status_code == 404
    assert client.get(f"{path}/luck/1").status_code == 404
    assert client.get(path).json() == played.json()
