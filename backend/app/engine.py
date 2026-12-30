from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
import json
from math import exp
import subprocess
import sys
import threading
from typing import Any

from . import bearoff
from .domain import BoardState, DiceRoll, PlayerColor, TurnMove

try:
    import gnubg_nn  # type: ignore
except Exception:  # pragma: no cover - optional dependency
    gnubg_nn = None


_GNUBG_ROLLOUT_LOCK = threading.Lock()


def _native_search(rows: tuple, dice: tuple[int, int] | None, depth: int, win_only: bool):
    completed = subprocess.run(
        [sys.executable, str(Path(__file__).with_name("native_scores.py"))],
        input=json.dumps([rows, dice, depth, win_only]),
        text=True, capture_output=True, timeout=4 if depth <= 2 else 55, check=True,
    )
    return json.loads(completed.stdout)


@lru_cache(maxsize=128)
def _native_scores(rows: tuple, dice: tuple[int, int], depth: int, win_only: bool = False) -> dict:
    """Keep win-only searches separate from searches that value gammons."""
    scores = _native_search(rows, dice, depth, win_only)
    if not scores:
        raise ValueError("No native scores")
    return scores


@lru_cache(maxsize=128)
def resignation_probabilities(rows: tuple) -> tuple[float, float] | None:
    """Pre-roll win and gammon-loss chances, without heuristic substitution."""
    if not GnuBgEngine.is_available():
        return None
    try:
        win, _, _, gammon, _ = _native_search(rows, None, 2, False)
        if 0 <= win <= 1 and 0 <= gammon <= 1 - win + 1e-6:
            return win, gammon
    except (subprocess.SubprocessError, OSError, ValueError, TypeError):
        pass
    return None


def _extract_rollout_probabilities(rollout_result: Any) -> Any:
    if (
        isinstance(rollout_result, (tuple, list))
        and len(rollout_result) == 2
        and isinstance(rollout_result[0], (tuple, list))
    ):
        return rollout_result[0]
    return rollout_result


def _run_rollout_subprocess(
    gnubg_board: list[list[int]],
    rollout_games: int,
    n_plies: int,
    win_only: bool = False,
) -> tuple[float, float, float, float, float]:
    payload = json.dumps(
        {
            "board": gnubg_board,
            "ngames": rollout_games,
            "n": n_plies,
            "win_only": win_only,
        }
    )
    script = (
        "import json, sys, gnubg_nn\n"
        "data=json.loads(sys.argv[1])\n"
        "if data['win_only']: gnubg_nn.set.score(1, 1)\n"
        "key=gnubg_nn.key_of_board(data['board'])\n"
        "r=gnubg_nn.rollout(key, ngames=int(data['ngames']), n=int(data['n']))\n"
        "print(json.dumps(r))\n"
    )
    completed = subprocess.run(
        [sys.executable, "-c", script, payload],
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    if completed.returncode != 0:
        stderr = completed.stderr.strip()
        raise RuntimeError(
            f"rollout subprocess failed with code {completed.returncode}: {stderr}"
        )

    stdout = completed.stdout.strip()
    if not stdout:
        raise RuntimeError("rollout subprocess returned no output")

    rollout_result = json.loads(stdout)
    probabilities = _extract_rollout_probabilities(rollout_result)
    return (
        float(probabilities[0]),
        float(probabilities[1]),
        float(probabilities[2]),
        float(probabilities[3]),
        float(probabilities[4]),
    )


@dataclass
class EvaluationResult:
    equity: float
    win_probability: float
    gammon_win_probability: float
    backgammon_win_probability: float
    lose_probability: float
    gammon_lose_probability: float
    backgammon_lose_probability: float


@dataclass
class MoveCandidate:
    move: TurnMove
    resulting_board: BoardState
    evaluation: EvaluationResult
    equity: float


@dataclass
class MoveAnalysisResult:
    best_move: MoveCandidate | None
    candidates: list[MoveCandidate]
    ranking_method: str = ""
    rollout_used: bool = False
    rollout_candidates_scored: int = 0
    rollout_errors: list[str] | None = None
    opening_book_applied: bool = False


class BackgammonEngine(ABC):
    @abstractmethod
    def evaluate_position(
        self, board_state: BoardState, player_color: PlayerColor
    ) -> EvaluationResult:
        raise NotImplementedError

    @abstractmethod
    def rank_moves(
        self,
        board_state_before_move: BoardState,
        dice_roll: DiceRoll,
        player_color: PlayerColor,
        deduplicate_final_states: bool = True,
        *,
        win_only: bool = False,
    ) -> MoveAnalysisResult:
        raise NotImplementedError


def _as_money_equity(
    win_probability: float,
    gammon_win_probability: float,
    backgammon_win_probability: float,
    gammon_lose_probability: float,
    backgammon_lose_probability: float,
) -> float:
    # GNU Backgammon style money equity from cubeless outcome probabilities.
    return (
        2.0 * win_probability
        - 1.0
        + gammon_win_probability
        + backgammon_win_probability
        - gammon_lose_probability
        - backgammon_lose_probability
    )


def _clamp_probability(value: float) -> float:
    return max(0.0, min(1.0, value))


# Opening-book entries use WHITE perspective coordinates.
# Key is normalized dice (higher, lower), value is exact checker moves.
OPENING_BOOK_WHITE: dict[tuple[int, int], list[tuple[int, int]]] = {
    (1, 1): [(13, 11), (13, 11), (6, 5), (6, 5)],

    (2, 1): [(13, 11), (6, 5)],
    (3, 1): [(8, 5), (6, 5)],
    (4, 1): [(13, 9), (24, 23)],
    (5, 1): [(24, 23), (13, 8)],
    (6, 1): [(13, 7), (8, 7)],

    (2, 2): [(13, 11), (13, 11), (6, 4), (6, 4)],

    (3, 2): [(24, 21), (13, 11)],
    (4, 2): [(8, 4), (6, 4)],
    (5, 2): [(24, 22), (13, 8)],
    (6, 2): [(24, 18), (13, 11)],

    (3, 3): [(8, 5), (8, 5), (6, 3), (6, 3)],

    (4, 3): [(13, 9), (13, 10)],
    (5, 3): [(8, 3), (6, 3)],
    (6, 3): [(24, 18), (13, 10)],

    (4, 4): [(24, 20), (24, 20), (13, 9), (13, 9)],

    (5, 4): [(13, 9), (13, 8)],
    (6, 4): [(24, 18), (13, 9)],

    (5, 5): [(24, 19), (24, 19), (13, 8), (13, 8)],

    (6, 5): [(24, 18), (18, 13)],

    (6, 6): [(24, 18), (24, 18), (13, 7), (13, 7)],
}


_INITIAL_BOARD_SIGNATURE = BoardState.initial().signature()


def _normalize_dice_pair(dice_roll: DiceRoll) -> tuple[int, int]:
    return tuple(sorted((dice_roll.die_1, dice_roll.die_2), reverse=True))


def _is_opening_position(board_state: BoardState) -> bool:
    return board_state.signature() == _INITIAL_BOARD_SIGNATURE


def _mirror_point(point_number: int) -> int:
    return 25 - point_number


def _opening_book_moves_for_player(
    dice_roll: DiceRoll, player_color: PlayerColor
) -> list[tuple[int, int]] | None:
    white_moves = OPENING_BOOK_WHITE.get(_normalize_dice_pair(dice_roll))
    if white_moves is None:
        return None

    if player_color == PlayerColor.WHITE:
        return white_moves

    return [(_mirror_point(src), _mirror_point(dst)) for src, dst in white_moves]


def _normalized_turn_move_edges(turn_move: TurnMove) -> list[tuple[int, int]]:
    edges: list[tuple[int, int]] = []
    for move in turn_move.moves:
        if move.from_bar or move.to_borne_off:
            return []
        if move.from_point is None or move.to_point is None:
            return []
        edges.append((move.from_point, move.to_point))
    return sorted(edges)


def _prefer_opening_book_candidate(
    board_state_before_move: BoardState,
    dice_roll: DiceRoll,
    player_color: PlayerColor,
    candidates: list[MoveCandidate],
) -> tuple[list[MoveCandidate], bool]:
    if not candidates or not _is_opening_position(board_state_before_move):
        return candidates, False

    book_moves = _opening_book_moves_for_player(dice_roll, player_color)
    if not book_moves:
        return candidates, False

    target_edges = sorted(book_moves)
    for index, candidate in enumerate(candidates):
        if _normalized_turn_move_edges(candidate.move) == target_edges:
            if index == 0:
                return candidates, False
            return [candidate, *candidates[:index], *candidates[index + 1 :]], True

    return candidates, False


def _pip_count(board_state: BoardState, player: PlayerColor) -> int:
    pip_total = board_state.bar_counts[player] * 25

    for point_number, point in enumerate(board_state.points, start=1):
        if point.owner != player or point.checker_count <= 0:
            continue

        distance = point_number if player == PlayerColor.WHITE else 25 - point_number
        pip_total += distance * point.checker_count

    return pip_total


def _blot_count(board_state: BoardState, player: PlayerColor) -> int:
    return sum(
        1
        for point in board_state.points
        if point.owner == player and point.checker_count == 1
    )


def _made_point_count(board_state: BoardState, player: PlayerColor) -> int:
    return sum(
        1
        for point in board_state.points
        if point.owner == player and point.checker_count >= 2
    )


class DummyEngine(BackgammonEngine):
    """Simple heuristic evaluator used until a stronger engine is integrated."""

    @staticmethod
    def _small_race(board: BoardState, player: PlayerColor, *, on_roll: bool) -> EvaluationResult | None:
        win = bearoff.win_chance(board, player, on_roll=on_roll)
        if win is None:
            return None
        return EvaluationResult(2 * win - 1, win, 0, 0, 1 - win, 0, 0)

    def evaluate_position(
        self, board_state: BoardState, player_color: PlayerColor
    ) -> EvaluationResult:
        exact = self._small_race(board_state, player_color, on_roll=True)
        if exact:
            return exact
        opponent = BoardState.opponent(player_color)

        player_borne_off = board_state.borne_off_counts[player_color]
        opponent_borne_off = board_state.borne_off_counts[opponent]
        borne_off_diff = player_borne_off - opponent_borne_off

        player_pip = _pip_count(board_state, player_color)
        opponent_pip = _pip_count(board_state, opponent)
        pip_diff = opponent_pip - player_pip

        player_blots = _blot_count(board_state, player_color)
        opponent_blots = _blot_count(board_state, opponent)
        blot_diff = opponent_blots - player_blots

        player_made_points = _made_point_count(board_state, player_color)
        opponent_made_points = _made_point_count(board_state, opponent)
        made_point_diff = player_made_points - opponent_made_points

        # Single checkers cannot be hit after the sides have passed each other.
        if not any(board_state.bar_counts.values()):
            white_back = max((i for i, p in enumerate(board_state.points) if p.owner == PlayerColor.WHITE), default=-1)
            black_back = next((i for i, p in enumerate(board_state.points) if p.owner == PlayerColor.BLACK), 24)
            if white_back < black_back:
                blot_diff = made_point_diff = 0

        bar_diff = board_state.bar_counts[opponent] - board_state.bar_counts[player_color]

        equity = (
            0.32 * borne_off_diff
            + 0.012 * pip_diff
            + 0.085 * made_point_diff
            + 0.065 * blot_diff
            + 0.13 * bar_diff
        )

        win_probability = _clamp_probability(1.0 / (1.0 + exp(-2.2 * equity)))
        lose_probability = 1.0 - win_probability

        gammon_win_probability = win_probability * _clamp_probability(
            0.04 + 0.018 * max(0, borne_off_diff) + 0.02 * max(0, bar_diff)
        )
        backgammon_win_probability = win_probability * _clamp_probability(
            0.005 + 0.01 * max(0, bar_diff) + 0.005 * max(0, made_point_diff)
        )

        gammon_lose_probability = lose_probability * _clamp_probability(
            0.04 + 0.018 * max(0, -borne_off_diff) + 0.02 * max(0, -bar_diff)
        )
        backgammon_lose_probability = lose_probability * _clamp_probability(
            0.005 + 0.01 * max(0, -bar_diff) + 0.005 * max(0, -made_point_diff)
        )

        if opponent_borne_off:
            gammon_win_probability = backgammon_win_probability = 0.0
        if player_borne_off:
            gammon_lose_probability = backgammon_lose_probability = 0.0
        gammon_win_probability = min(gammon_win_probability, win_probability * 0.65)
        backgammon_win_probability = min(backgammon_win_probability, win_probability * 0.3)
        gammon_lose_probability = min(gammon_lose_probability, lose_probability * 0.65)
        backgammon_lose_probability = min(
            backgammon_lose_probability, lose_probability * 0.3
        )

        return EvaluationResult(
            equity=equity,
            win_probability=win_probability,
            gammon_win_probability=gammon_win_probability,
            backgammon_win_probability=backgammon_win_probability,
            lose_probability=lose_probability,
            gammon_lose_probability=gammon_lose_probability,
            backgammon_lose_probability=backgammon_lose_probability,
        )

    def rank_moves(
        self,
        board_state_before_move: BoardState,
        dice_roll: DiceRoll,
        player_color: PlayerColor,
        deduplicate_final_states: bool = True,
        *,
        win_only: bool = False,
    ) -> MoveAnalysisResult:
        legal_moves = board_state_before_move.generate_legal_turn_moves(
            player=player_color,
            dice_roll=dice_roll,
            deduplicate_final_states=deduplicate_final_states,
        )

        candidates: list[MoveCandidate] = []
        for legal_move in legal_moves:
            resulting_board = board_state_before_move.copy()
            for single_move in legal_move.moves:
                resulting_board.apply_single_checker_move(single_move)

            evaluation = self._small_race(resulting_board, player_color, on_roll=False)
            if evaluation is None:
                evaluation = self.evaluate_position(resulting_board, player_color)
            candidates.append(
                MoveCandidate(
                    move=legal_move,
                    resulting_board=resulting_board,
                    evaluation=evaluation,
                    equity=evaluation.equity,
                )
            )

        candidates.sort(key=lambda candidate: candidate.equity, reverse=True)
        opening_book_applied = False
        if not win_only:
            candidates, opening_book_applied = _prefer_opening_book_candidate(
                board_state_before_move=board_state_before_move,
                dice_roll=dice_roll,
                player_color=player_color,
                candidates=candidates,
            )
        return MoveAnalysisResult(
            best_move=candidates[0] if candidates else None,
            candidates=candidates,
            ranking_method=(
                "Dummy heuristic equity (borne-off, pip count, blots, made points, bar)."
            ),
            rollout_used=False,
            rollout_candidates_scored=0,
            opening_book_applied=opening_book_applied,
        )


class GnuBgEngine(DummyEngine):
    """GnuBg-backed evaluator with automatic fallback to DummyEngine."""

    def __init__(
        self,
        fallback_engine: BackgammonEngine | None = None,
        n_plies: int = 0,
        use_rollout_for_ranking: bool = True,
        use_rollout_subprocess: bool = True,
        rollout_games: int = 324,
        rollout_top_k: int = 3,
        rollout_level: int = 3,
        rollout_trials: int = 300,
    ) -> None:
        self._fallback_engine = fallback_engine or DummyEngine()
        self._n_plies = n_plies
        self._use_rollout_for_ranking = use_rollout_for_ranking
        self._use_rollout_subprocess = use_rollout_subprocess
        self._rollout_games = rollout_games
        self._rollout_top_k = rollout_top_k
        self._rollout_level = rollout_level
        self._rollout_trials = rollout_trials

    @staticmethod
    def is_available() -> bool:
        return gnubg_nn is not None

    @staticmethod
    def _point_for_perspective(
        point_number: int, perspective_player: PlayerColor
    ) -> int:
        if perspective_player == PlayerColor.WHITE:
            return point_number
        return 25 - point_number

    @classmethod
    def _build_gnubg_row_for_player(
        cls, board_state: BoardState, perspective_player: PlayerColor
    ) -> list[int]:
        # gnubg-nn expects points 1..24 in indices 0..23 and bar at index 24.
        row = [0] * 25

        for point_number, point in enumerate(board_state.points, start=1):
            if point.owner != perspective_player or point.checker_count <= 0:
                continue
            perspective_point = cls._point_for_perspective(
                point_number, perspective_player
            )
            row[perspective_point - 1] += point.checker_count

        row[24] = board_state.bar_counts[perspective_player]
        return row

    @classmethod
    def board_state_to_gnubg_board(
        cls, board_state: BoardState, player_color: PlayerColor
    ) -> list[list[int]]:
        """
        Convert our absolute board representation into gnubg-nn's 2x25 board:
        - row 0: opponent perspective
        - row 1: player perspective (probabilities are returned for this side)
        - indices 0..23: points 1..24
        - index 24: bar
        - borne-off is implicit (15 - row sum)
        """
        opponent = BoardState.opponent(player_color)
        opponent_row = cls._build_gnubg_row_for_player(board_state, opponent)
        player_row = cls._build_gnubg_row_for_player(board_state, player_color)
        return [opponent_row, player_row]

    def _evaluate_with_gnubg(
        self, board_state: BoardState, player_color: PlayerColor
    ) -> EvaluationResult:
        if gnubg_nn is None:
            raise RuntimeError("gnubg_nn is unavailable")

        gnubg_board = self.board_state_to_gnubg_board(board_state, player_color)
        raw_probabilities: Any = gnubg_nn.probabilities(gnubg_board, self._n_plies)

        return self._evaluation_from_probabilities(raw_probabilities)

    def _native_rank_candidates(
        self,
        board_state_before_move: BoardState,
        dice_roll: DiceRoll,
        player_color: PlayerColor,
        deduplicate_final_states: bool,
        win_only: bool = False,
    ) -> list[MoveCandidate]:
        if gnubg_nn is None:
            raise RuntimeError("gnubg_nn is unavailable")

        legal_moves = board_state_before_move.generate_legal_turn_moves(
            player=player_color,
            dice_roll=dice_roll,
            deduplicate_final_states=deduplicate_final_states,
        )

        if not legal_moves:
            return []
        if len(legal_moves) == 1:
            # No decision to rank. Native best_move can fail on a forced
            # pass or the final bear-off. Score the sole position directly.
            move = legal_moves[0]
            after = board_state_before_move.copy()
            for step in move.moves:
                after.apply_single_checker_move(step)
            evaluation = DummyEngine._small_race(after, player_color, on_roll=False)
            if evaluation is None:
                evaluation = self._fallback_engine.evaluate_position(after, player_color)
            return [MoveCandidate(move, after, evaluation, evaluation.equity)]

        rows = self.board_state_to_gnubg_board(board_state_before_move, player_color)
        if not all(map(sum, rows)):
            # The native library can crash on synthetic or finished positions.
            return []
        scores = _native_scores(
            tuple(map(tuple, rows)), _normalize_dice_pair(dice_roll), self._n_plies, win_only
        )
        opponent = BoardState.opponent(player_color)
        by_key: dict[str, list[MoveCandidate]] = {}
        for move in legal_moves:
            board = board_state_before_move.copy()
            for step in move.moves:
                board.apply_single_checker_move(step)
            key = gnubg_nn.key_of_board(self.board_state_to_gnubg_board(board, opponent))
            if key not in scores:
                # Don't mix heuristic and native equities in a single ranking.
                return []
            probabilities, equity = scores[key]
            # The move list reports *opponent-on-roll* probabilities but
            # *mover* equity. Convert the former for the coach and match proxy.
            evaluation = self._flip_post_move_eval(self._evaluation_from_probabilities(probabilities))
            by_key.setdefault(key, []).append(MoveCandidate(move, board, evaluation, equity))

        return [candidate for key in scores for candidate in by_key.get(key, [])]

    @staticmethod
    def _flip_post_move_eval(opp_eval: EvaluationResult) -> EvaluationResult:
        """Convert an evaluation taken from the opponent's POV (with the
        opponent on roll, which is the post-move reality) back into the
        moving player's POV. Equity inverts; win/lose probabilities swap;
        gammon-win swaps with gammon-lose; backgammon-win swaps with
        backgammon-lose. Without this, a post-move evaluation done with
        the just-moved player at board[1] gives them a phantom on-roll
        bonus and badly inflates their win probability.
        """
        return EvaluationResult(
            equity=-opp_eval.equity,
            win_probability=1.0 - opp_eval.win_probability,
            gammon_win_probability=opp_eval.gammon_lose_probability,
            backgammon_win_probability=opp_eval.backgammon_lose_probability,
            lose_probability=opp_eval.win_probability,
            gammon_lose_probability=opp_eval.gammon_win_probability,
            backgammon_lose_probability=opp_eval.backgammon_win_probability,
        )

    @staticmethod
    def _evaluation_from_probabilities(raw_probabilities: Any) -> EvaluationResult:
        win_probability = _clamp_probability(float(raw_probabilities[0]))
        gammon_win_probability = _clamp_probability(float(raw_probabilities[1]))
        backgammon_win_probability = _clamp_probability(float(raw_probabilities[2]))
        gammon_lose_probability = _clamp_probability(float(raw_probabilities[3]))
        backgammon_lose_probability = _clamp_probability(float(raw_probabilities[4]))
        lose_probability = _clamp_probability(1.0 - win_probability)

        equity = _as_money_equity(
            win_probability=win_probability,
            gammon_win_probability=gammon_win_probability,
            backgammon_win_probability=backgammon_win_probability,
            gammon_lose_probability=gammon_lose_probability,
            backgammon_lose_probability=backgammon_lose_probability,
        )

        return EvaluationResult(
            equity=equity,
            win_probability=win_probability,
            gammon_win_probability=gammon_win_probability,
            backgammon_win_probability=backgammon_win_probability,
            lose_probability=lose_probability,
            gammon_lose_probability=gammon_lose_probability,
            backgammon_lose_probability=backgammon_lose_probability,
        )

    def _evaluate_with_rollout(
        self, board_state: BoardState, player_color: PlayerColor, *, win_only: bool = False
    ) -> EvaluationResult:
        if gnubg_nn is None:
            raise RuntimeError("gnubg_nn is unavailable")

        gnubg_board = self.board_state_to_gnubg_board(board_state, player_color)
        if self._use_rollout_subprocess or win_only:
            probabilities: Any = _run_rollout_subprocess(
                gnubg_board,
                self._rollout_games,
                self._n_plies,
                win_only,
            )
        else:
            position_id = gnubg_nn.position_id(gnubg_board)
            with _GNUBG_ROLLOUT_LOCK:
                rollout_result: Any = gnubg_nn.rollout(
                    position_id,
                    ngames=self._rollout_games,
                    n=self._n_plies,
                    level=self._rollout_level,
                    nt=self._rollout_trials,
                    std=0,
                )
            probabilities = _extract_rollout_probabilities(rollout_result)

        return self._evaluation_from_probabilities(probabilities)

    def _can_use_rollout_in_current_thread(self) -> bool:
        """
        gnubg_nn.rollout may crash in non-main threads on some platforms.
        Subprocess rollout is thread-safe from the API server threadpool.
        """
        if self._use_rollout_subprocess:
            return True
        return threading.current_thread() is threading.main_thread()

    def evaluate_position(
        self, board_state: BoardState, player_color: PlayerColor
    ) -> EvaluationResult:
        if not self.is_available():
            return self._fallback_engine.evaluate_position(board_state, player_color)

        try:
            return self._evaluate_with_gnubg(board_state, player_color)
        except Exception:
            return self._fallback_engine.evaluate_position(board_state, player_color)

    def rank_moves(
        self,
        board_state_before_move: BoardState,
        dice_roll: DiceRoll,
        player_color: PlayerColor,
        deduplicate_final_states: bool = True,
        *,
        win_only: bool = False,
    ) -> MoveAnalysisResult:
        if self.is_available():
            try:
                candidates = self._native_rank_candidates(
                    board_state_before_move=board_state_before_move,
                    dice_roll=dice_roll,
                    player_color=player_color,
                    deduplicate_final_states=deduplicate_final_states,
                    win_only=win_only,
                )
            except Exception:
                candidates = []
        else:
            candidates = []

        if not candidates:
            fallback = self._fallback_engine.rank_moves(
                board_state_before_move=board_state_before_move,
                dice_roll=dice_roll,
                player_color=player_color,
                deduplicate_final_states=deduplicate_final_states,
                win_only=win_only,
            )
            return MoveAnalysisResult(
                best_move=fallback.best_move,
                candidates=fallback.candidates,
                ranking_method="gnubg-nn unavailable; fallback to Dummy heuristic equity.",
                rollout_used=False,
                rollout_candidates_scored=0,
                rollout_errors=None,
                opening_book_applied=fallback.opening_book_applied,
            )

        if len(candidates) == 1:
            return MoveAnalysisResult(
                best_move=candidates[0],
                candidates=candidates,
                ranking_method="Forced play (only one legal outcome).",
            )

        rollout_scored = 0
        rollout_errors: list[str] = []
        rollout_condition = (
            self.is_available()
            and self._use_rollout_for_ranking
            and self._can_use_rollout_in_current_thread()
            and candidates
        )
        if rollout_condition:
            rollout_opponent = BoardState.opponent(player_color)
            rollout_count = min(max(1, self._rollout_top_k), len(candidates))
            for index in range(rollout_count):
                candidate = candidates[index]
                try:
                    # Roll out from the post-move position with the OPPONENT
                    # on roll (which is what actually happens next), then flip.
                    # Otherwise gnubg simulates a phantom free turn for the
                    # just-moved player and inflates their win probability.
                    opp_rollout_eval = self._evaluate_with_rollout(
                        candidate.resulting_board, rollout_opponent, win_only=win_only
                    )
                    rollout_eval = self._flip_post_move_eval(opp_rollout_eval)
                except Exception as exc:
                    rollout_errors.append(
                        f"candidate {index + 1}: {exc.__class__.__name__}: {exc}"
                    )
                    continue
                candidates[index] = MoveCandidate(
                    move=candidate.move,
                    resulting_board=candidate.resulting_board,
                    evaluation=rollout_eval,
                    equity=rollout_eval.equity,
                )
                rollout_scored += 1

            candidates.sort(key=lambda candidate: candidate.equity, reverse=True)

        # Keep the live GNUBG engine ranking authoritative. We do not force an
        # opening-book move to the top here because that can contradict the
        # displayed equities and make the analysis list internally inconsistent.
        opening_book_applied = False

        if not self.is_available():
            ranking_method = (
                "gnubg-nn unavailable; fallback to Dummy heuristic equity."
            )
        elif rollout_condition and rollout_scored > 0:
            ranking_method = (
                "GNU Backgammon native move ranking + rollout re-ranking for top candidates."
            )
        elif rollout_condition:
            if rollout_errors:
                ranking_method = (
                    "GNU Backgammon native move ranking; rollout attempted but failed for all candidates."
                )
            else:
                ranking_method = (
                    "GNU Backgammon native move ranking; rollout attempted but not applied."
                )
        elif self._use_rollout_for_ranking:
            ranking_method = (
                "GNU Backgammon native move ranking only (rollout skipped because subprocess rollout is disabled)."
            )
        else:
            ranking_method = "GNU Backgammon native move ranking only (rollout disabled)."

        return MoveAnalysisResult(
            best_move=candidates[0] if candidates else None,
            candidates=candidates,
            ranking_method=ranking_method,
            rollout_used=rollout_scored > 0,
            rollout_candidates_scored=rollout_scored,
            rollout_errors=rollout_errors or None,
            opening_book_applied=opening_book_applied,
        )


def create_default_engine(n_plies: int = 0) -> BackgammonEngine:
    return GnuBgEngine(n_plies=n_plies, use_rollout_for_ranking=False)
