"""One isolated, paired checker-play rollout. Read a position and write one JSON result.

Each trial uses the same future rolls for every candidate. Play both sides with
GNU's static evaluator, then estimate the remaining chance at the depth limit.
The cube stays fixed. Never call the native rollout binding or a live game API.
"""

from __future__ import annotations

from functools import lru_cache
import json
from math import fsum, sqrt
from random import Random
from statistics import NormalDist
import sys

from pydantic import BaseModel, Field, StrictInt

from . import native_luck
from .domain import BoardState, DiceRoll, PlayerColor


Steps = list[tuple[StrictInt | None, StrictInt | None]]
Rows = tuple[tuple[int, ...], tuple[int, ...]]


class Position(BaseModel):
    board: BoardState
    player: PlayerColor
    dice: tuple[StrictInt, StrictInt]
    played: Steps
    hint: Steps | None = None
    context: tuple[StrictInt, StrictInt, StrictInt]
    trials: StrictInt = Field(ge=2, le=1296)
    depth: StrictInt = Field(ge=1, le=8)
    seed: StrictInt


def _positions(request: Position):
    """Validate whole turns, then collapse all orders that leave the same board."""
    from .engine import GnuBgEngine

    board = request.board
    for color in PlayerColor:
        on_board = sum(p.checker_count for p in board.points if p.owner == color)
        remaining = on_board + board.bar_counts[color]
        if not remaining or remaining + board.borne_off_counts[color] != 15:
            raise ValueError("Expected 15 checkers per player in an unfinished game")

    legal = board.generate_legal_turn_moves(
        request.player, DiceRoll(*request.dice), deduplicate_final_states=False
    )
    opponent = board.opponent(request.player)
    choices = {}
    played = hint = None
    for turn in legal:
        after = board.copy()
        for move in turn.moves:
            after.apply_single_checker_move(move)
        # Row 1 is always the player about to roll, initially our opponent.
        rows = tuple(map(tuple, GnuBgEngine.board_state_to_gnubg_board(after, opponent)))
        steps = [(m.from_point, m.to_point) for m in turn.moves]
        choices.setdefault(rows, steps)
        if request.hint == steps:
            hint = rows
            choices[rows] = steps
        if request.played == steps:
            played = rows
    if played is None or (request.hint is not None and hint is None):
        raise ValueError("The played turn and recommendation must be legal for this roll")
    choices[played] = request.played
    return choices, played, hint


def _chance(native, rows: Rows, values) -> float:
    """Score a position for the original player, using the side on roll's outcomes."""
    waiting, rolling = rows
    wins, losses = values
    if not any(waiting):
        # A checker in the winner's home board or on the bar makes a backgammon.
        return losses[0 if sum(rolling) < 15 else 1 + any(rolling[18:])]
    if rolling[0] == 1 and sum(rolling) == 1:
        # Every roll takes the last checker off before the other side moves.
        return wins[0 if sum(waiting) < 15 else 1 + any(waiting[18:])]
    win, gammon, backgammon, lose_g, lose_bg = native.probabilities(rows, 0)
    if not (0 <= win <= 1 and 0 <= backgammon <= gammon <= win + 1e-6
            and 0 <= lose_bg <= lose_g <= 1 - win + 1e-6):
        raise ValueError("Invalid GNU outcome probabilities")
    # Each gammon probability includes backgammons.
    p = (win * wins[0] + (1 - win) * losses[0]
         + gammon * (wins[1] - wins[0]) + backgammon * (wins[2] - wins[1])
         + lose_g * (losses[1] - losses[0]) + lose_bg * (losses[2] - losses[1]))
    return min(1.0, max(0.0, p))


def _simulate(native, starts, values, request: Position):
    # All values, including those used to choose opponent replies, are the
    # original mover's chances. Opponent wins therefore pay our loss values.
    payoffs = (values, values[::-1])

    @lru_cache(maxsize=8192)
    def reply(rows, dice, opponent):
        keys = native.moves(rows, *dice)
        if not isinstance(keys, (tuple, list)):
            raise ValueError("Invalid GNU move list")
        # moves() keeps the just-played side in row 1. Flip even on a pass.
        positions = (
            (native.board_from_position_key(key)[::-1] for key in keys)
            if keys else [rows[::-1]]
        )
        take = min if opponent else max
        return take(
            (_chance(native, after, payoffs[not opponent]), after) for after in positions
        )

    samples = [[] for _ in starts]
    random = Random(request.seed)
    rolls = [(max(a, b), min(a, b)) for a in range(1, 7) for b in range(1, 7)]
    for _ in range(request.trials):
        sequence = [random.choice(rolls) for _ in range(request.depth)]
        for start, results in zip(starts, samples):
            rows = start
            if not any(rows[0]):
                results.append(_chance(native, rows, payoffs[True]))
                continue
            opponent = True
            for dice in sequence:
                score, rows = reply(rows, dice, opponent)
                if not any(rows[0]):
                    break
                opponent = not opponent
            results.append(score)
    return samples


def _compare(samples):
    """Use paired differences. Adjust for selecting the winner among all pairs."""
    n = len(samples[0])
    means = [fsum(sample) / n for sample in samples]
    best = max(range(len(means)), key=means.__getitem__)
    pairs = len(means) * (len(means) - 1) // 2
    # Approximate simultaneous 95% intervals cover simulation noise only.
    z = NormalDist().inv_cdf(1 - 0.025 / pairs)
    for chance, sample in zip(means, samples):
        loss = means[best] - chance
        variance = fsum((a - b - loss) ** 2 for a, b in zip(samples[best], sample)) / (n - 1)
        margin = z * sqrt(variance / n)
        yield dict(chance=chance, loss=loss, margin=margin, close=loss <= margin)


def analyze(request: Position) -> dict:
    need, other, cube = request.context
    if not (1 <= need <= 9 and 1 <= other <= 9 and cube in (1, 2, 4, 8, 16)):
        raise ValueError("Invalid historical score or cube")
    choices, played, hint = _positions(request)
    if len(choices) == 1:
        return {"forced": True}

    import gnubg_nn

    native_luck.gnubg_nn = gnubg_nn
    values = native_luck.outcome_values(request.context)
    if not all(0 <= p <= 1 for row in values for p in row):
        raise ValueError("Invalid match equity")
    # Static scores only select contenders. Every displayed candidate, even
    # one outside this shortlist, receives exactly the same simulation budget.
    ranked = sorted(choices, key=lambda rows: _chance(gnubg_nn, rows, values[::-1]), reverse=True)
    count = 3 if request.trials > 216 else 2
    starts = ranked[:count]
    for rows in (played, hint):
        if rows is not None and rows not in starts:
            starts.append(rows)

    samples = _simulate(gnubg_nn, starts, values, request)
    candidates = [
        dict(moves=choices[rows], played=rows == played, hint=rows == hint, **stats)
        for rows, stats in zip(starts, _compare(samples))
    ]
    candidates.sort(key=lambda c: c["chance"], reverse=True)
    return {
        "trials": request.trials,
        "depth": request.depth,
        "basis": "game" if max(need, other) <= cube else "match",
        "candidates": candidates,
    }


if __name__ == "__main__":
    if sys.platform == "win32":
        import ctypes
        kernel = ctypes.windll.kernel32
        kernel.SetErrorMode(kernel.GetErrorMode() | 0x0002)
    json.dump(analyze(Position.model_validate_json(sys.stdin.buffer.read())), sys.stdout, allow_nan=False)
