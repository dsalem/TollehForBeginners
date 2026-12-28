import subprocess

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
    assert cube.decide_cube(game) == action

    game = _race(PlayerColor.WHITE, 1, opposing, 1)
    game.cube_offered_by = PlayerColor.WHITE
    assert cube.decide_cube(game) == "reject"


@pytest.mark.skipif(not GnuBgEngine.is_available(), reason="Optional GNU Backgammon engine")
def test_native_redouble_changes_with_score_and_stake(monkeypatch):
    monkeypatch.setattr(cube, "_fallback_decision", lambda *_: pytest.fail("native failure"))
    game = _race(PlayerColor.BLACK, 3, 3, 6)
    game.score_white = 2
    assert cube.decide_cube(game) == "roll"
    game.cube_owner, game.cube_value = PlayerColor.BLACK, 2
    assert cube.decide_cube(game) == "offer"
    game.score_white, game.score_black = 0, 2
    assert cube.decide_cube(game) == "roll"

    game = _race(PlayerColor.WHITE, 3, 3, 6)
    game.cube_owner = game.cube_offered_by = PlayerColor.WHITE
    game.cube_value = 2
    game.score_black = 2
    assert cube.decide_cube(game) == "reject"
    game.score_black, game.score_white = 0, 2
    assert cube.decide_cube(game) == "accept"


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
    assert cube.decide_cube(game) == "offer"
    assert game.current_dice_roll is None
    assert game.cube_offered_by is None
