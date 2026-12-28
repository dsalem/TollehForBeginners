import json
import subprocess
from unittest.mock import Mock

import pytest

from backend.app import cube
from backend.app.dice import DiceSequence
from backend.app.domain import BoardState, GameMode, GameState, PlayerColor, Point
from backend.app.engine import GnuBgEngine


def _game(mover: PlayerColor) -> GameState:
    return GameState.new_game("cube", GameMode.VS_COMPUTER, starting_player=mover, match_length=5)


def _race(mover: PlayerColor, own: int, opposing: int, point: int) -> GameState:
    game = _game(mover)
    other = BoardState.opponent(mover)
    board = BoardState.empty()
    own_point, other_point = (point, 19) if mover == PlayerColor.WHITE else (25 - point, 6)
    board.points[own_point - 1] = Point(mover, own)
    board.points[other_point - 1] = Point(other, opposing)
    board.borne_off_counts = {mover: 15 - own, other: 15 - opposing}
    game.board_state = board
    return game


@pytest.fixture(params=["heuristic", "native"])
def evaluator(request, monkeypatch):
    if request.param == "heuristic":
        monkeypatch.setattr(GnuBgEngine, "is_available", lambda: False)
    elif not GnuBgEngine.is_available():
        pytest.skip("Optional GNU Backgammon engine is unavailable")
    else:
        # A failed native search must not accidentally pass the native tests.
        monkeypatch.setattr(cube, "_fallback_decision", lambda *_: pytest.fail("native failure"))
    return "estimate" if request.param == "heuristic" else "gnu"


def test_even_game_rolls_and_takes_but_trailer_doubles_post_crawford(evaluator):
    game = _game(PlayerColor.WHITE)
    game.cube_offered_by = PlayerColor.WHITE
    assert cube.decide_cube(game) == "accept"

    game = _game(PlayerColor.BLACK)
    assert cube.decide_cube(game) == "roll"
    game.score_black, game.score_white = 3, 4
    game.crawford_used = True
    assert cube.decide_cube(game) == "offer"


@pytest.mark.parametrize("opposing,action", [(5, "offer"), (15, "roll")])
def test_certain_single_can_cash_but_certain_gammon_plays_on(evaluator, opposing, action):
    game = _race(PlayerColor.BLACK, 1, opposing, 1)
    review = cube.evaluate_cube(game)
    assert review.source == evaluator
    assert review.too_good == (opposing == 15)
    assert review.double == (action == "offer")
    chances = (review.no_double, review.double_take, review.double_pass)
    if evaluator == "gnu":
        # GNU match table at 5-away/5-away after scoring 1, 2 or 4 points.
        # An ordinary win ties passing. A certain gammon is worth playing on.
        expected = (0.573, 0.645, 0.573) if opposing == 5 else (0.645, 0.843, 0.573)
        assert chances == pytest.approx(expected, abs=0.0001)
    else:
        assert chances == (None, None, None)
    assert cube.decide_cube(game) == action

    game = _race(PlayerColor.WHITE, 1, opposing, 1)
    game.cube_offered_by = PlayerColor.WHITE
    assert cube.evaluate_cube(game) == review
    assert cube.decide_cube(game) == "reject"


@pytest.mark.skipif(not GnuBgEngine.is_available(), reason="Optional GNU Backgammon engine")
def test_native_redouble_changes_with_score_and_stake(monkeypatch):
    monkeypatch.setattr(cube, "_fallback_decision", lambda *_: pytest.fail("native failure"))
    game = _race(PlayerColor.BLACK, 3, 3, 6)
    game.score_white = 2
    assert cube.decide_cube(game) == "roll"
    game.cube_owner, game.cube_value = PlayerColor.BLACK, 2
    trailing = cube.evaluate_cube(game)
    # A pass gives Black two points, tying the score at 3-away/3-away.
    assert trailing.double_pass == pytest.approx(0.5, abs=0.0001)
    assert trailing.no_double < trailing.double_pass < trailing.double_take
    assert cube.decide_cube(game) == "offer"
    game.score_white, game.score_black = 0, 2
    leading = cube.evaluate_cube(game)
    assert leading.double_pass == pytest.approx(0.843, abs=0.0001)
    assert leading.double_take < leading.no_double < leading.double_pass
    assert cube.decide_cube(game) == "roll"

    game = _race(PlayerColor.WHITE, 3, 3, 6)
    game.cube_owner = game.cube_offered_by = PlayerColor.WHITE
    game.cube_value = 2
    game.score_black = 2
    assert cube.evaluate_cube(game) == trailing
    assert cube.decide_cube(game) == "reject"
    game.score_black, game.score_white = 0, 2
    assert cube.evaluate_cube(game) == leading
    assert cube.decide_cube(game) == "accept"


@pytest.fixture
def worker(monkeypatch):
    cube._native_decision.cache_clear()
    run = Mock()
    monkeypatch.setattr(GnuBgEngine, "is_available", lambda: True)
    monkeypatch.setattr(cube.subprocess, "run", run)
    yield run
    cube._native_decision.cache_clear()


def test_offer_response_and_review_use_the_same_search(worker):
    game = _game(PlayerColor.BLACK)
    # Doubler improves from 46% to 51% against a correct take.
    worker.return_value.stdout = json.dumps([1, 1, 0, 0.46, 0.51, 0.573])
    assert cube.decide_cube(game) == "offer"
    game.cube_offered_by = PlayerColor.BLACK
    assert cube.decide_cube(game) == "accept"
    assert cube.evaluate_cube(game) == cube.CubeEvaluation(True, True, False, "gnu", 0.46, 0.51, 0.573)
    worker.assert_called_once()


@pytest.mark.parametrize(
    "native,expected",
    [
        ([0.5, 1.00000024, 0.5], (0.5, 1.0, 0.5)),
        ([-0.00000012, 0.6, 0.5], (0.0, 0.6, 0.5)),
        ([0.5, 1.5, 0.5], (None, None, None)),
        ([0.5, None, 0.5], (None, None, None)),
        ([], (None, None, None)),
    ],
)
def test_numeric_noise_is_clamped_and_unverified_costs_are_omitted(worker, native, expected):
    worker.return_value.stdout = json.dumps([1, 0, 0, *native])
    review = cube.evaluate_cube(_game(PlayerColor.WHITE))
    assert review == cube.CubeEvaluation(True, False, False, "gnu", *expected)


def test_failed_worker_falls_back_without_reading_dice(monkeypatch):
    game = _race(PlayerColor.BLACK, 1, 5, 1)
    game.dice_sequence = DiceSequence("00" * 32, "player")
    monkeypatch.setattr(DiceSequence, "pair", lambda *a, **kw: pytest.fail("read dice"))
    monkeypatch.setattr(GnuBgEngine, "is_available", lambda: True)

    def timeout(rows, need, other, stake):
        assert sum(rows[1]) == 1 and sum(rows[0]) == 5
        assert (need, other, stake) == (5, 5, 1)
        raise subprocess.TimeoutExpired("worker", 4)

    monkeypatch.setattr(cube, "_native_decision", timeout)
    assert cube.evaluate_cube(game) == cube.CubeEvaluation(True, False, False, "estimate")
    assert cube.decide_cube(game) == "offer"
    assert game.current_dice_roll is None
    assert game.cube_offered_by is None
