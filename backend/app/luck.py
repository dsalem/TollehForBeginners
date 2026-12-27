"""Exact chances of legal opportunities from the position before a turn."""

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from itertools import combinations_with_replacement

from .domain import BoardState, DiceRoll, PlayerColor, TurnMove
from .engine import _pip_count


@dataclass(frozen=True)
class LuckEvent:
    kind: str
    label: str
    count: int
    available: bool
    played: bool


@dataclass(frozen=True)
class LuckAnalysis:
    total: int
    opening: bool
    events: list[LuckEvent]


def _after_turn(board: BoardState, turn: TurnMove) -> BoardState:
    after = board.copy()
    for step in turn.moves:
        after.apply_single_checker_move(step)
    return after


def _positions(board: BoardState, player: PlayerColor, roll: DiceRoll) -> Iterator[BoardState]:
    if not roll.is_double:
        # The turn generator enforces both die orders and the higher-die rule.
        for turn in board.generate_legal_turn_moves(player, roll):
            yield _after_turn(board, turn)
        return

    # Four identical dice can give thousands of paths to the same position.
    # All events depend only on the resulting board. Merge equivalent paths
    # after each die and keep only the deepest layer (maximum dice played).
    layer = [board]
    for die in roll.values:
        next_layer = {}
        for position in layer:
            for step in position._generate_legal_single_checker_moves_for_die(player, die):
                after = position.copy()
                after.apply_single_checker_move(step)
                next_layer[after.signature()] = after
        if not next_layer:
            break
        layer = list(next_layer.values())
    yield from layer


def _targets(
    board: BoardState, player: PlayerColor, actual: BoardState, passed: bool
) -> Iterator[tuple[str, str, Callable[[BoardState], bool]]]:
    opponent = board.opponent(player)
    on_bar = board.bar_counts[player]
    off = board.borne_off_counts[player]
    before_pips = _pip_count(board, player)
    after_pips = _pip_count(actual, player)
    if passed:
        yield "pass", "Forced pass", lambda end: _pip_count(end, player) == before_pips
        if not on_bar:
            yield "play", "Make a legal move", lambda end: _pip_count(end, player) < before_pips

    if off >= 11:
        yield "win", "Win this turn", lambda end: end.borne_off_counts[player] == 15

    # A hit is still a hit when the attacking checker moves on. The original
    # blot is gone in every such final position, including an empty point.
    hits = [
        i for i, point in enumerate(board.points)
        if point.owner == opponent and point.checker_count == 1
        and actual.points[i].owner != opponent
    ]
    if len(hits) > 1:
        yield "hits", f"Hit at least {len(hits)} checkers", (
            lambda end: end.bar_counts[opponent] >= board.bar_counts[opponent] + len(hits)
        )
    for i in hits:
        yield "hit_point", f"Hit on point {i + 1}", lambda end, i=i: end.points[i].owner != opponent
    if on_bar:
        yield "enter", "Enter from the bar", lambda end: end.bar_counts[player] < on_bar
    if not hits and any(p.owner == opponent and p.checker_count == 1 for p in board.points):
        yield "hit", "Hit a checker", lambda end: end.bar_counts[opponent] > board.bar_counts[opponent]

    for i, point in enumerate(actual.points):
        before = board.points[i]
        if point.owner != player or point.checker_count < 2:
            continue
        if before.owner == player and before.checker_count >= 2:
            continue
        yield "make_point", f"Make point {i + 1}", (
            lambda end, i=i: end.points[i].owner == player and end.points[i].checker_count >= 2
        )

    if actual.borne_off_counts[player] < 15:
        taken = max(1, actual.borne_off_counts[player] - off)
        label = "Bear off a checker" if taken == 1 else f"Bear off at least {taken} checkers"
        yield "bear_off", label, lambda end: end.borne_off_counts[player] >= off + taken
        if not passed:
            distance = before_pips - after_pips
            unit = "pip" if distance == 1 else "pips"
            yield "advance", f"Advance at least {distance} {unit}", (
                lambda end: _pip_count(end, player) <= after_pips
            )


def analyze_luck(
    board: BoardState, player: PlayerColor, dice: DiceRoll, move: TurnMove, opening: bool = False
) -> LuckAnalysis:
    """Count each roll once per opportunity, regardless of how many plays achieve it."""
    actual = _after_turn(board, move)
    targets = list(_targets(board, player, actual, not move.moves))
    actual_pair = tuple(sorted((dice.die_1, dice.die_2)))
    counts = [0] * len(targets)
    available = [False] * len(targets)
    total = 0
    for low, high in combinations_with_replacement(range(1, 7), 2):
        if opening and low == high:
            continue  # Tied opening rolls are rerolled.
        weight = 1 if low == high else 2
        total += weight
        rolled = (low, high) == actual_pair
        remaining = set(range(len(targets)))
        for position in _positions(board, player, DiceRoll(low, high)):
            for i in tuple(remaining):
                if targets[i][2](position):
                    counts[i] += weight
                    available[i] |= rolled
                    remaining.remove(i)
            if not remaining:
                break

    events = [
        LuckEvent(kind, label, counts[i], available[i], predicate(actual))
        for i, (kind, label, predicate) in enumerate(targets)
        if counts[i]
    ]
    return LuckAnalysis(total, opening, events)
