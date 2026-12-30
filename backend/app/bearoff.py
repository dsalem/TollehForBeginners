"""Exact small races, with no contact or possible gammons."""

from functools import lru_cache
from itertools import combinations_with_replacement

from .domain import BoardState, PlayerColor


def _remaining(board: BoardState, player: PlayerColor) -> tuple[int, ...] | None:
    count = 15 - board.borne_off_counts[player]
    if count > 3 or board.bar_counts[player]:
        return None
    home = board.points[:6] if player == PlayerColor.WHITE else board.points[-6:][::-1]
    row = tuple(i for i, p in enumerate(home, 1) if p.owner == player for _ in range(p.checker_count))
    return row if len(row) == count else None


@lru_cache(maxsize=8192)
def _play(row: tuple[int, ...], dice: tuple[int, ...]) -> frozenset[tuple[int, ...]]:
    """Sorted distances of at most three home checkers, after playing the dice in order."""
    if not dice or not row:
        return frozenset((row,))
    die = dice[0]
    outcomes = set()
    for index, point in enumerate(row):
        if index and point == row[index - 1]:
            continue
        if point < die and point != row[-1]:
            continue  # Overshoots remove only the checker furthest from the tray.
        rest = row[:index] + row[index + 1:]
        if point > die:
            rest = tuple(sorted((*rest, point - die)))
        outcomes.update(_play(rest, dice[1:]))
    return frozenset(outcomes)


@lru_cache(maxsize=84)
def _rolls(row: tuple[int, ...]) -> tuple:
    results = []
    for a, b in combinations_with_replacement(range(1, 7), 2):
        if a == b:
            results.append((1, _play(row, (a,) * 4)))
        else:
            results.append((2, _play(row, (a, b)) | _play(row, (b, a))))
    return tuple(results)


@lru_cache(maxsize=8192)
def _win(on_roll: tuple[int, ...], waiting: tuple[int, ...]) -> float:
    if not waiting:
        return 0.0
    if not on_roll:
        return 1.0
    # Subtract the opponent's lowest achievable win chance per roll.
    # Each recursive play decreases the total pips still on the table.
    return 1 - sum(
        weight * min(_win(waiting, after) for after in choices)
        for weight, choices in _rolls(on_roll) if () not in choices
    ) / 36


def win_chance(board: BoardState, player: PlayerColor, *, on_roll: bool) -> float | None:
    ours = _remaining(board, player)
    theirs = _remaining(board, board.opponent(player))
    if ours is None or theirs is None:
        return None
    return _win(ours, theirs) if on_roll else 1 - _win(theirs, ours)


def finishing_rolls(board: BoardState, player: PlayerColor) -> int | None:
    row = _remaining(board, player)
    if not row:
        return None
    return sum(weight for weight, choices in _rolls(row) if () in choices)
