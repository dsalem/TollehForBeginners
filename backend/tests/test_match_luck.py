from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from backend.app import main, match_luck
from backend.app.domain import BoardState, DiceRoll, PlayerColor, Point


WHITE, BLACK = PlayerColor.WHITE, PlayerColor.BLACK


def _turn(board, player, pair, *, choose=lambda turn: True):
    dice = DiceRoll(*pair)
    move = next(t for t in board.generate_legal_turn_moves(player, dice) if choose(t))
    after = board.copy()
    for step in move.moves:
        after.apply_single_checker_move(step)
    return main.TurnHistoryEntry(player, dice, move, board, after, None, datetime.now(UTC))


def _race(player, men=4):
    """The opponent wins on the very next roll."""
    board = BoardState.empty()
    opponent = board.opponent(player)
    board.points[5 if player == WHITE else 18] = Point(player, men)
    board.points[23 if player == WHITE else 0] = Point(opponent, 1)
    board.borne_off_counts.update({player: 15 - men, opponent: 14})
    return board


@pytest.fixture(params=["basic", "gnu"])
def method(request, monkeypatch):
    engine = match_luck.GnuBgEngine
    if request.param == "basic":
        monkeypatch.setattr(engine, "is_available", staticmethod(lambda: False))
    elif not engine.is_available():
        pytest.skip("Optional GNU Backgammon library unavailable")
    return request.param


def test_openings_mirrored_finishes_and_reset_board(method):
    history = []
    for player in (WHITE, BLACK):
        history.append(_turn(BoardState.initial(), BoardState.opponent(player), (3, 1)))
        history.append(_turn(_race(player), player, (6, 6)))
    # Starting the next game has already replaced the first winning board.
    history[1].board_after = BoardState.initial()
    summary = match_luck.summarize(history, [0, 2])
    assert summary.method == method and summary.basis == "game"
    assert (summary.games, summary.drops, len(summary.turns)) == (2, 0, 4)
    assert summary.turns[0].best == pytest.approx(summary.turns[2].best, abs=1e-5)
    for opener, finish in zip(summary.turns[::2], summary.turns[1::2]):
        assert opener.before == pytest.approx(0.5)
        assert 0 <= opener.best <= 1
        assert 0 <= opener.played <= opener.best + 1e-6
        assert finish.before == pytest.approx(1 / 36, abs=1e-5)
        assert finish.best == pytest.approx(1)
        assert finish.played == pytest.approx(1)


def test_ordered_roll_weights_pass_and_missed_win(method):
    blocked = BoardState.empty()
    blocked.points[:6] = [Point(WHITE, 2) for _ in range(6)]
    blocked.bar_counts[BLACK] = 1
    blocked.borne_off_counts.update({WHITE: 3, BLACK: 14})
    choice = _race(WHITE, men=1)
    choice.points[2] = Point(WHITE, 1)
    choice.borne_off_counts[WHITE] -= 1
    two_pips_left = _race(WHITE, men=1)
    two_pips_left.points[23], two_pips_left.points[22] = Point(), Point(BLACK, 1)
    history = [
        _turn(BoardState.initial(), WHITE, (6, 5)),
        _turn(blocked, BLACK, (4, 2)),
        # The player could bear both off, but moves 6 to 3 first.
        _turn(choice, WHITE, (6, 3), choose=lambda t: t.moves[0].to_point == 3),
        _turn(_race(BLACK, men=1), BLACK, (2, 2)),
        _turn(two_pips_left, WHITE, (1, 2)),
    ]
    assert not history[1].move_played.moves
    summary = match_luck.summarize(history, [0])
    assert summary.method == method
    _, passed, missed, won, lost = summary.turns
    assert passed.before == pytest.approx(passed.best, abs=1e-5)
    assert passed.played == pytest.approx(passed.best, abs=1e-5)
    assert missed.best == pytest.approx(1)
    assert missed.played == pytest.approx(0, abs=1e-5)
    # A single man on the six wins with a sum >= 6 (26 rolls), plus 2–2.
    assert won.before == pytest.approx(27 / 36, abs=1e-5)
    assert won.best == pytest.approx(1)
    assert lost.before == pytest.approx(27 / 36, abs=1e-5)
    assert lost.played == pytest.approx(0)


@pytest.mark.skipif(not match_luck.GnuBgEngine.is_available(), reason="GNU required")
def test_native_match_chances_use_historical_score_and_cube():
    opener = _turn(BoardState.initial(), BLACK, (3, 1))
    finish = _turn(_race(WHITE), WHITE, (6, 6))
    opener.match_context = (2, 2, 1)
    for cube, chance in [(1, 0.685), (2, 1.0)]:
        finish.match_context = (2, 2, cube)
        result = match_luck.summarize([opener, finish], [0])
        assert result.method == "gnu" and result.basis == "match"
        assert result.turns[0].before == pytest.approx(0.5)
        assert result.turns[1].played == pytest.approx(chance, abs=0.002)
        # All other rolls lose a single, worth the opposite match probability.
        expected = (chance + 35 * (1 - chance)) / 36
        assert result.turns[1].before == pytest.approx(expected, abs=0.002)

    opener.match_context = (1, 2, 1)
    assert match_luck.summarize([opener], [0]).turns[0].before > 0.5
    finish.match_context = None
    assert match_luck.summarize([opener, finish], [0]).basis == "game"


def test_endpoint_requires_finished_match_and_counts_cube_drop(monkeypatch):
    monkeypatch.setattr(main, "IN_MEMORY_GAMES", {})
    monkeypatch.setattr(main, "GAME_MOVE_HISTORY", {})
    monkeypatch.setattr(main, "SNAPSHOTS", None)
    monkeypatch.setattr(main, "_build_post_move_analysis", lambda **kwargs: None)
    dice = iter([3, 1, 3, 1, 2, 1])
    monkeypatch.setattr(main, "randint", lambda a, b: next(dice))
    client = TestClient(main.app)
    assert client.get("/games/missing/match-luck").status_code == 404
    game = client.post("/games", json={"mode": "LOCAL", "match_length": 3}).json()
    path = f"/games/{game['game_id']}"
    opening = {
        "player": "WHITE", "dice_roll": game["current_dice_roll"],
        "moves": [{"from_point": 8, "to_point": 5}, {"from_point": 6, "to_point": 5}],
    }
    assert client.post(f"{path}/move", json=opening).status_code == 200
    assert client.get(f"{path}/match-luck").status_code == 409
    assert client.post(f"{path}/cube/offer", json={"player": "BLACK"}).status_code == 200
    drop = client.post(f"{path}/cube/respond", json={"player": "WHITE", "action": "reject"})
    assert drop.json()["score"] == {"BLACK": 1, "WHITE": 0}
    assert client.get(f"{path}/match-luck").status_code == 409

    # A legal drop cannot win the match. Finish game two with a gammon.
    assert client.post(f"{path}/move", json=opening).status_code == 200
    board = BoardState.empty()
    board.points[23], board.points[5] = Point(BLACK, 1), Point(WHITE, 15)
    board.borne_off_counts[BLACK] = 14
    main.IN_MEMORY_GAMES[game["game_id"]].board_state = board
    roll = client.post(f"{path}/roll").json()["dice_roll"]
    end = client.post(f"{path}/move", json={
        "player": "BLACK", "dice_roll": roll, "moves": [{"from_point": 24, "to_borne_off": True}],
    })
    assert end.json()["winner"] == "BLACK"
    response = client.get(f"{path}/match-luck")
    assert response.status_code == 200
    result = response.json()
    assert result["method"] in ("gnu", "basic")
    assert result["basis"] == ("match" if result["method"] == "gnu" else "game")
    assert (result["games"], result["drops"], len(result["turns"])) == (2, 1, 3)
    assert result["turns"][0]["before"] == pytest.approx(0.5)
    assert client.get(path).json() == end.json()
