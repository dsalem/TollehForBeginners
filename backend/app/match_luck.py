"""Separate roll quality from checker choices, using one evaluator for both seats."""

from dataclasses import dataclass
from itertools import combinations_with_replacement
import json
from pathlib import Path
import subprocess
import sys
from threading import BoundedSemaphore
from typing import TYPE_CHECKING, Literal

from .domain import BoardState, DiceRoll, PlayerColor
from .engine import DummyEngine, GnuBgEngine, _pip_count
from .luck import _positions

if TYPE_CHECKING:
    from .main import TurnHistoryEntry


@dataclass(frozen=True)
class TurnChances:
    before: float
    best: float
    played: float


@dataclass(frozen=True)
class MatchLuck:
    method: Literal["gnu", "basic"]
    basis: Literal["match", "game"]
    turns: list[TurnChances]
    games: int
    drops: int


_workers = BoundedSemaphore(2)


def _basic_turn(entry, after: BoardState, opening: bool) -> TurnChances:
    """For installations without GNU, compare all rolls in game-win units."""
    engine = DummyEngine()
    player = entry.player
    opponent = BoardState.opponent(player)

    def chance(board):
        if board.borne_off_counts[player] == 15:
            return 1.0
        if board.borne_off_counts[opponent] >= 13 and _pip_count(board, opponent) <= 3:
            # One or two checkers in an unobstructed three-pip race finish
            # even with 1-2 or double ones. A closed point can still block.
            home = board.points[:3] if opponent == PlayerColor.WHITE else board.points[-3:]
            if not any(p.owner == player and p.checker_count >= 2 for p in home):
                return 0.0
        return 1 - engine.evaluate_position(board, opponent).win_probability

    played = chance(after)
    actual = sorted([entry.dice_roll.die_1, entry.dice_roll.die_2])
    total = 0.0
    best = played
    for low, high in combinations_with_replacement(range(1, 7), 2):
        if opening and [low, high] != actual:
            continue
        positions = _positions(entry.board_before, player, DiceRoll(low, high))
        p = max(chance(board) for board in positions)
        if [low, high] == actual:
            best = p = max(played, p)
        total += p * (1 if low == high else 2)
    return TurnChances(0.5 if opening else total / 36, best, played)


def summarize(history: list["TurnHistoryEntry"], openings: list[int], resignations: int = 0) -> MatchLuck:
    starts = set(openings)
    # An older saved match may lack the historical score or cube. Never mix
    # game-win and match-win units within the same comparison.
    scored = all(t.match_context is not None for t in history)
    completed = 0
    positions = []
    for i, entry in enumerate(history):
        # The stored board_after can already be the next game's starting board.
        after = entry.board_before.copy()
        for step in entry.move_played.moves:
            after.apply_single_checker_move(step)
        completed += int(after.borne_off_counts[entry.player] == 15)
        positions.append((entry, after, i in starts))

    games = len(openings)
    drops = max(0, games - completed - resignations)
    with _workers:
        if GnuBgEngine.is_available():
            rows = GnuBgEngine.board_state_to_gnubg_board
            payload = [
                (rows(entry.board_before, entry.player), rows(after, entry.player),
                 sorted([entry.dice_roll.die_1, entry.dice_roll.die_2], reverse=True),
                 opening, entry.match_context if scored else (1, 1, 1))
                for entry, after, opening in positions
            ]
            result = subprocess.run(
                [sys.executable, str(Path(__file__).with_name("native_luck.py"))],
                input=json.dumps(payload), capture_output=True, text=True, check=True, timeout=35,
            )
            chances = [TurnChances(*values) for values in json.loads(result.stdout)]
            return MatchLuck("gnu", "match" if scored else "game", chances, games, drops)

        chances = [_basic_turn(*position) for position in positions]
        return MatchLuck("basic", "game", chances, games, drops)
