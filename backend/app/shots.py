"""Which legal rolls can hit an exposed checker on the opponent's next turn?"""

from dataclasses import dataclass
from functools import lru_cache
from itertools import combinations_with_replacement

from .domain import BoardState, PlayerColor


@dataclass(frozen=True)
class Shot:
    point: int
    count: int


@dataclass(frozen=True)
class HitRisk:
    hit_count: int
    points: tuple[Shot, ...]
    contact: bool
    total: int = 36


def hit_risk(board: BoardState, player: PlayerColor) -> HitRisk:
    """Count legal hits, not whether an opponent would choose to play them."""
    attacker = board.opponent(player)
    # Positive checkers attack towards zero. Point 25 is the attacker's bar.
    points = [p.checker_count if p.owner == attacker else -p.checker_count for p in board.points]
    if attacker == PlayerColor.BLACK:
        points.reverse()
    return _count((0, *points, board.bar_counts[attacker]), bool(board.bar_counts[player]), attacker)


@lru_cache(maxsize=256)
def _count(row: tuple[int, ...], defender_on_bar: bool, attacker: PlayerColor) -> HitRisk:
    back = max((i for i, count in enumerate(row) if count > 0), default=0)
    contact = bool(back and (defender_on_bar or min(row[:back]) < 0))
    if not contact:
        return HitRisk(0, (), False)
    targets = [i for i in range(1, back) if row[i] == -1]
    if not targets:
        return HitRisk(0, (), True)

    # This search needs only maximum dice played and a bit for each target.
    # Avoid allocating every possible full board and move for all 36 rolls.
    @lru_cache(maxsize=4096)
    def search(position: tuple[int, ...], dice: tuple[int, ...]) -> tuple[int, int]:
        furthest = next((i for i in range(25, 0, -1) if position[i] > 0), 0)
        sources = (25,) if furthest == 25 else range(furthest, 0, -1)
        used = hits = 0
        for source in sources:
            if position[source] <= 0:
                continue
            target = source - dice[0]
            if target <= 0:
                if furthest > 6 or (target < 0 and source != furthest):
                    continue
            elif position[target] <= -2:
                continue
            hit = 1 << target if target > 0 and position[target] == -1 else 0
            count = 1
            if len(dice) > 1:
                after = list(position)
                after[source] -= 1
                if target > 0:
                    after[target] = 1 if hit else after[target] + 1
                more, later = search(tuple(after), dice[1:])
                count += more
                hit |= later
            if count > used:
                used, hits = count, hit
            elif count == used:
                hits |= hit
        return used, hits

    total = 0
    counts = dict.fromkeys(targets, 0)
    for low, high in combinations_with_replacement(range(1, 7), 2):
        if low == high:
            _, hits = search(row, (low,) * 4)
            weight = 1
        else:
            used, hits = search(row, (high, low))
            other, alternatives = search(row, (low, high))
            # When only one die is playable the higher die takes precedence.
            if other > used:
                hits = alternatives
            elif used == other == 2:
                hits |= alternatives
            weight = 2
        if hits:
            total += weight
            for point in targets:
                if hits & (1 << point):
                    counts[point] += weight
    search.cache_clear()
    return HitRisk(total, tuple(
        Shot(i if attacker == PlayerColor.WHITE else 25 - i, count)
        for i, count in counts.items() if count
    ), True)
