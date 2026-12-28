"""Evaluate all rolls for a finished match in one isolated GNU Backgammon process."""

from functools import lru_cache
from itertools import combinations_with_replacement
import json
import sys


@lru_cache(maxsize=512)
def match_chance(need, other):
    if need <= 0:
        return 1.0
    if other <= 0:
        return 0.0
    return (1 + gnubg_nn.equities.value(need, other)) / 2


def outcome_values(context):
    # Mover's chance of winning the match after a single, gammon or backgammon.
    # Hold this game's cube fixed. Both players use the same match equity table.
    need, other, cube = context
    return (
        [match_chance(need - n * cube, other) for n in (1, 2, 3)],
        [match_chance(need, other - n * cube) for n in (1, 2, 3)],
    )


def chance(rows, values):
    # Native moves() retains the original perspective. The opponent rolls next.
    opp, mover = rows
    wins, losses = values
    if not any(mover):
        return wins[0] if sum(opp) < 15 else wins[2 if any(opp[18:]) else 1]
    if opp[0] == 1 and sum(opp) == 1:
        return losses[0] if sum(mover) < 15 else losses[2 if any(mover[18:]) else 1]
    lose, lose_g, lose_bg, win_g, win_bg = gnubg_nn.probabilities(rows[::-1], 0)
    # Gammon probabilities include backgammons.
    p = (
        (1 - lose) * wins[0] + lose * losses[0]
        + win_g * (wins[1] - wins[0]) + win_bg * (wins[2] - wins[1])
        + lose_g * (losses[1] - losses[0]) + lose_bg * (losses[2] - losses[1])
    )
    return min(1.0, max(0.0, p))


def best_for_pair(board, high, low, values):
    keys = gnubg_nn.moves(board, high, low)
    if not keys:  # Forced pass, opponent now on roll.
        return chance(board, values)
    return max(chance(gnubg_nn.board_from_position_key(key), values) for key in keys)


def evaluate(board, after, dice, opening, context):
    values = outcome_values(context)
    played = chance(after, values)
    best = max(played, best_for_pair(board, *dice, values))
    if opening and context[0] == context[1]:
        # Before either player rolls, the symmetric start is exactly even.
        return 0.5, best, played

    total = 0.0
    if opening:
        other_values = outcome_values((context[1], context[0], context[2]))
    for low, high in combinations_with_replacement(range(1, 7), 2):
        if opening and high == low:
            continue
        p = best if [high, low] == dice else best_for_pair(board, high, low, values)
        if opening:
            # Either side can start. Each non-tied roll-off is equally likely.
            total += p + 1 - best_for_pair(board[::-1], high, low, other_values)
        else:
            total += p * (1 if high == low else 2)
    return total / (30 if opening else 36), best, played


if __name__ == "__main__":
    if sys.platform == "win32":
        import ctypes
        kernel = ctypes.windll.kernel32
        kernel.SetErrorMode(kernel.GetErrorMode() | 0x0002)
    import gnubg_nn

    scores = [evaluate(*turn) for turn in json.load(sys.stdin)]
    json.dump(scores, sys.stdout, allow_nan=False)
