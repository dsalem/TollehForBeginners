"""Pre-roll doubling and take decisions, always from the offerer's perspective."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
import json
import subprocess
import sys
from typing import Literal

if __name__ != "__main__":
    # The standalone native worker needs neither the application nor its engine.
    from .domain import GameState, PlayerColor
    from .engine import DummyEngine, GnuBgEngine


@dataclass(frozen=True)
class CubeEvaluation:
    """Both decisions and the offerer's match-win probability for each line.

    The responder minimizes the offerer's chance. Their own chance is 1 - p.
    The fallback recommends actions without assigning a numeric review cost.
    """

    double: bool
    take: bool
    too_good: bool
    source: Literal["gnu", "estimate"]
    no_double: float | None = None
    double_take: float | None = None
    double_pass: float | None = None


@lru_cache(maxsize=128)
def _native_decision(rows: tuple, need: int, other: int, cube: int) -> CubeEvaluation:
    # GNU's score and cube ownership are process-global. Keep them out of the
    # API process, including when several matches are being evaluated at once.
    result = subprocess.run(
        [sys.executable, __file__],
        input=json.dumps([rows, need, other, cube]),
        text=True, capture_output=True, timeout=4, check=True,
    )
    double, take, too_good, *chances = json.loads(result.stdout)
    if any(flag not in (0, 1) for flag in (double, take, too_good)):
        raise ValueError("Invalid native cube decision")
    # With set.score(), GNU's last three outputs are already match-winning
    # probabilities. Allow single-precision roundoff at certain wins/losses.
    # If an older binding only supplies flags, keep its playing decisions.
    if len(chances) == 3 and all(
        type(p) in (int, float) and -1e-6 <= p <= 1 + 1e-6 for p in chances
    ):
        chances = [min(1.0, max(0.0, p)) for p in chances]
    else:
        chances = []
    return CubeEvaluation(bool(double and not too_good), bool(take), bool(too_good), "gnu", *chances)


@lru_cache(maxsize=256)
def _match_chance(need: int, other: int, post_crawford: bool) -> float:
    """Fallback only. Assume even future games, doubling after Crawford."""
    if need <= 0:
        return 1.0
    if other <= 0:
        return 0.0
    stake = 2 if post_crawford else 1
    next_post_crawford = min(need, other) == 1
    return (
        _match_chance(need - stake, other, next_post_crawford)
        + _match_chance(need, other - stake, next_post_crawford)
    ) / 2


def _fallback_decision(game: GameState, rows: tuple, need: int, other: int) -> CubeEvaluation:
    opponent, mover = rows
    # One or two checkers on the ace point always finish this roll. Play on
    # for a certain gammon if the opponent hasn't borne off a checker yet.
    if 0 < sum(mover) <= 2 and not any(mover[1:]):
        return CubeEvaluation(sum(opponent) < 15, False, sum(opponent) == 15, "estimate")

    ev = DummyEngine().evaluate_position(game.board_state, game.cube_offered_by or game.current_turn)

    def chance(*, won: int = 0, lost: int = 0) -> float:
        # The caller already excluded the Crawford game and dead cubes.
        return _match_chance(need - won, other - lost, other == 1)

    def play(stake: int) -> float:
        win, lose = chance(won=stake), chance(lost=stake)
        value = ev.win_probability * win + ev.lose_probability * lose
        # Gammon probabilities include backgammons. Charge each extra point
        # only once, and never award gammons against a side already off.
        if sum(opponent) == 15:
            gammon = chance(won=2 * stake)
            value += ev.gammon_win_probability * (gammon - win)
            value += ev.backgammon_win_probability * (chance(won=3 * stake) - gammon)
        if sum(mover) == 15:
            gammon = chance(lost=2 * stake)
            value += ev.gammon_lose_probability * (gammon - lose)
            value += ev.backgammon_lose_probability * (chance(lost=3 * stake) - gammon)
        return value

    cube = game.cube_value
    roll, taken, passed = play(cube), play(2 * cube), chance(won=cube)
    # Save a live cube for a clearer advantage unless we can cash now or
    # the opponent already wins the match on a single at the current stake.
    reserve = 0.15 * (passed - chance(lost=cube)) if other > cube else 0.0
    double = roll < passed and (taken >= passed or taken > roll + reserve)
    # The reserve changes the decision without modeling future redoubles.
    # These fixed-stake estimates would give misleading numeric error costs.
    too_good = roll > passed and taken >= passed
    return CubeEvaluation(double, taken <= passed, too_good, "estimate")


def evaluate_cube(game: GameState) -> CubeEvaluation:
    """Evaluate the position before the roll, including any pending offer.

    The board, offerer and pre-double stake are unchanged when responding,
    so both decisions reuse one cached GNU search.
    """
    mover = game.cube_offered_by or game.current_turn
    need, other = game.match_length - game.score_white, game.match_length - game.score_black
    if mover == PlayerColor.BLACK:
        need, other = other, need
    rows = tuple(map(tuple, GnuBgEngine.board_state_to_gnubg_board(game.board_state, mover)))
    if GnuBgEngine.is_available():
        try:
            return _native_decision(rows, need, other, game.cube_value)
        except (subprocess.SubprocessError, OSError, ValueError, TypeError):
            pass
    return _fallback_decision(game, rows, need, other)


def decide_cube(game: GameState) -> str:
    """Choose a legal offer vs roll, or respond to the pending offer."""
    decision = evaluate_cube(game)
    if game.cube_offered_by is not None:
        return "accept" if decision.take else "reject"
    return "offer" if decision.double else "roll"


if __name__ == "__main__":
    if sys.platform == "win32":
        import ctypes
        kernel = ctypes.windll.kernel32
        kernel.SetErrorMode(kernel.GetErrorMode() | 0x0002)
    import gnubg_nn

    rows, need, other, cube = json.load(sys.stdin)
    # In this binding O is row 1 and the first score, X is row 0. The side
    # on roll owns any non-centered cube eligible for a legal redouble.
    gnubg_nn.set.score(need, other)
    if cube > 1:
        gnubg_nn.set.cube(cube, b"O")
    key = gnubg_nn.key_of_board(rows)
    # One-ply search, O on roll, verbose result with independent double/take flags.
    result = gnubg_nn.evaluate_cube_decision(key, 1, -1, b"O", 1)
    json.dump(result, sys.stdout, allow_nan=False)
