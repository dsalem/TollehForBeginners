from __future__ import annotations

import logging
import os
import subprocess
from bisect import bisect_right
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import asynccontextmanager
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from enum import Enum
from functools import lru_cache
from itertools import groupby
from random import choices
from secrets import SystemRandom
from string import ascii_uppercase, digits
from threading import RLock
from time import monotonic, time
from typing import Literal
from uuid import uuid4

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, TypeAdapter
from starlette.middleware.gzip import GZipMiddleware

from .domain import (
    BoardState,
    ComputerDifficulty,
    ComputerTurnPhase,
    DiceRoll,
    GameMode,
    GameState,
    MoveValidationError,
    PlayerColor,
    Point,
    Resignation,
    SingleCheckerMove,
    TurnMove,
)
from .engine import (
    EvaluationResult,
    GnuBgEngine,
    MoveAnalysisResult,
    MoveCandidate,
    _pip_count,
    create_default_engine,
)
from . import accounts, bearoff, ratings, rooms, stats_db
from .accounts import CurrentUser, OptionalUser
from . import dice as fair_dice
from .cube import decide_cube
from .cube_review import CubeReview, review_page
from .luck import LuckAnalysis, analyze_luck
from .match_luck import MatchLuck, summarize
from .resignation import computer_resignation
from .rollout_jobs import RolloutJobs, RolloutQueueFull
from .shots import HitRisk, hit_risk
from .snapshots import SnapshotStore


@asynccontextmanager
async def _lifespan(application: FastAPI):
    # Only the serving process owns the worker, never an import or a native child.
    application.state.rollouts = None
    if GnuBgEngine.is_available():
        try:
            jobs = RolloutJobs.configured()
            jobs.start()
            application.state.rollouts = jobs
        except Exception:
            logging.getLogger(__name__).exception("Post-match analysis unavailable")
    try:
        yield
    finally:
        if application.state.rollouts is not None:
            application.state.rollouts.stop()
            application.state.rollouts = None


app = FastAPI(title="Backgammon API", lifespan=_lifespan)
app.state.rollouts = None

app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=3)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Bring up the SQLite stats schema on boot (idempotent).
stats_db.init_db()
accounts.init_db()
ratings.init_db()
app.include_router(accounts.router)
app.include_router(ratings.router)
SNAPSHOTS = SnapshotStore.configured()
_restore_lock = RLock()
_advancing: set[str] = set()
# Compatibility for matches created before verification and old API clients.
randint = SystemRandom().randint

IN_MEMORY_GAMES: dict[str, GameState] = {}
ONLINE_LOBBIES: dict[str, "OnlineLobby"] = {}
ONLINE_GAME_SESSIONS: dict[str, "OnlineGameSession"] = {}
GAME_MOVE_HISTORY: dict[str, list["TurnHistoryEntry"]] = {}
COMPUTER_PLAYER = PlayerColor.BLACK
def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, str(default)))
    except ValueError:
        return default


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() not in ("", "0", "false", "no", "off")


# Native lookahead runs in a separate process. Keep two plies for the
# shortlist and use static scores for moves pruned by the engine.
# Override via env:
#   TOLLEH_ANALYSIS_PLIES        (default 2; gnubg "Strong")
#   TOLLEH_ANALYSIS_ROLLOUTS     (default false; rollout is broken here)
#   TOLLEH_ROLLOUT_GAMES         (default 216; lower = faster, less accurate)
#   TOLLEH_ROLLOUT_TOP_K         (default 5; how many top candidates to rollout)
_ANALYSIS_PLIES = _env_int("TOLLEH_ANALYSIS_PLIES", 2)
_ANALYSIS_ROLLOUTS = _env_bool("TOLLEH_ANALYSIS_ROLLOUTS", False)
_ANALYSIS_ROLLOUT_GAMES = _env_int("TOLLEH_ROLLOUT_GAMES", 216)
_ANALYSIS_ROLLOUT_TOP_K = _env_int("TOLLEH_ROLLOUT_TOP_K", 5)

ENGINE = GnuBgEngine(
    n_plies=_ANALYSIS_PLIES,
    use_rollout_for_ranking=_ANALYSIS_ROLLOUTS,
    rollout_games=_ANALYSIS_ROLLOUT_GAMES,
    rollout_top_k=_ANALYSIS_ROLLOUT_TOP_K,
)
# Computer player keeps its existing 1-ply search — bumping this affects
# every move it makes and would noticeably slow gameplay. Analysis is
# decoupled so both sides are graded with the same deeper search.
COMPUTER_RANKING_ENGINE = create_default_engine(n_plies=1)
# Weights run from best to worst. Truncate them for shorter lists so
# Intermediate still favors first place less than Advanced with two plays.
_COMPUTER_MOVE_WEIGHTS = {
    ComputerDifficulty.BEGINNER: (20, 20, 20, 20, 20),
    ComputerDifficulty.INTERMEDIATE: (50, 30, 20),
    ComputerDifficulty.ADVANCED: (80, 20),
    ComputerDifficulty.EXPERT: (100,),
}
COMPUTER_ROLL_DISPLAY_SECONDS = 0.38
COMPUTER_MOVED_DISPLAY_SECONDS = 0.5


@dataclass
class OnlineLobby:
    lobby_code: str
    host_player_id: str
    match_length: int = 1
    guest_player_id: str | None = None
    game_id: str | None = None
    dice_sequence: fair_dice.DiceSequence | None = None
    host: accounts.User | None = None
    invited_user_id: str | None = None
    invite_deadline: float | None = None
    async_until: float | None = None
    rematch_from: str | None = None
    rematch_by: PlayerColor | None = None


@dataclass
class OnlineGameSession:
    game_id: str
    lobby_code: str
    white_player_id: str
    black_player_id: str
    players: dict[PlayerColor, accounts.User] = field(default_factory=dict)
    rating_result: ratings.RatingResult | None = None
    rematch_code: str | None = None


class GameBroadcastManager:
    def __init__(self) -> None:
        self._subscribers: dict[str, set[WebSocket]] = {}

    async def connect(self, game_id: str, websocket: WebSocket) -> None:
        await websocket.accept()
        sockets = self._subscribers.setdefault(game_id, set())
        sockets.add(websocket)

    def disconnect(self, game_id: str, websocket: WebSocket) -> None:
        sockets = self._subscribers.get(game_id)
        if not sockets:
            return
        sockets.discard(websocket)
        if not sockets:
            self._subscribers.pop(game_id, None)

    async def broadcast_game_state(
        self, game: GameState, post_move_analysis: PostMoveAnalysisResponse | None = None
    ) -> None:
        sockets = list(self._subscribers.get(game.game_id, set()))
        if not sockets:
            return

        payload = {
            "type": "game_state",
            "game": _serialize_game_state(
                game, post_move_analysis=post_move_analysis
            ).model_dump(mode="json"),
        }
        dead: list[WebSocket] = []
        for socket in sockets:
            try:
                await socket.send_json(payload)
            except Exception:
                dead.append(socket)

        for socket in dead:
            self.disconnect(game.game_id, socket)


BROADCASTS = GameBroadcastManager()


@dataclass
class TurnHistoryEntry:
    player: PlayerColor
    dice_roll: DiceRoll
    move_played: TurnMove
    board_before: BoardState
    board_after: BoardState
    analysis_result: "PostMoveAnalysisResponse | None"
    timestamp: datetime
    # Points still needed by mover and opponent, then the cube before this play.
    match_context: tuple[int, int, int] | None = None


class DiceRollModel(BaseModel):
    die_1: int = Field(ge=1, le=6)
    die_2: int = Field(ge=1, le=6)


class SingleCheckerMoveModel(BaseModel):
    from_point: int | None = Field(default=None, ge=1, le=24)
    to_point: int | None = Field(default=None, ge=1, le=24)
    from_bar: bool = False
    to_borne_off: bool = False


class TurnMoveModel(BaseModel):
    player: PlayerColor
    dice_roll: DiceRollModel
    moves: list[SingleCheckerMoveModel]


class CreateGameRequest(BaseModel):
    mode: GameMode
    computer_difficulty: ComputerDifficulty | None = None
    match_length: int = Field(default=1)
    dice: fair_dice.DiceRequest | None = None


class ScoreResponse(BaseModel):
    WHITE: int
    BLACK: int


class CubeActionRequest(BaseModel):
    player: PlayerColor
    action: str | None = None


class ResignRequest(BaseModel):
    player: PlayerColor
    multiplier: Literal[1, 2]
    game_number: int = Field(ge=1)
    turn_index: int = Field(ge=0)


class ResignResponseRequest(ResignRequest):
    accept: bool


class CreateLobbyRequest(BaseModel):
    match_length: int = Field(default=1)
    dice: fair_dice.DiceRequest | None = None
    friend_id: str | None = Field(default=None, min_length=1, max_length=64)
    by_turn: bool = False


class CreateLobbyResponse(BaseModel):
    lobby_code: str
    player_id: str
    player_color: PlayerColor
    game_id: str | None
    status: str


class LobbyStatusResponse(BaseModel):
    lobby_code: str
    game_id: str | None
    host_joined: bool
    guest_joined: bool
    status: str
    dice: fair_dice.DiceRequest | None = None


class JoinLobbyRequest(BaseModel):
    player_id: str | None = None
    guest_seed: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")


class JoinLobbyResponse(BaseModel):
    lobby_code: str
    game_id: str
    player_id: str
    player_color: PlayerColor
    status: str
    account_bound: bool = False


class PointResponse(BaseModel):
    owner: PlayerColor | None
    checker_count: int


class BoardStateResponse(BaseModel):
    points: list[PointResponse]
    bar_counts: dict[PlayerColor, int]
    borne_off_counts: dict[PlayerColor, int]


class SingleCheckerMoveResponse(BaseModel):
    player: PlayerColor
    from_point: int | None
    to_point: int | None
    from_bar: bool
    to_borne_off: bool


class TurnMoveResponse(BaseModel):
    player: PlayerColor
    dice_roll: DiceRollModel
    moves: list[SingleCheckerMoveResponse]


class GameResult(BaseModel):
    game_number: int
    game_winner: PlayerColor
    points_won: int
    score_before: ScoreResponse
    score_after: ScoreResponse
    cube_value: int
    reason: Literal["single", "gammon", "backgammon", "pass", "resignation"]


class GameStateResponse(BaseModel):
    game_id: str
    mode: GameMode
    players: dict[PlayerColor, accounts.User] = Field(default_factory=dict)
    rating_result: ratings.RatingResult | None = None
    computer_difficulty: ComputerDifficulty | None
    board_state: BoardStateResponse
    current_turn: PlayerColor
    computer_turn_phase: ComputerTurnPhase | None
    turn_number: int
    current_dice_roll: DiceRollModel | None
    match_length: int
    score: ScoreResponse
    cube_value: int
    cube_owner: PlayerColor | None
    cube_offered_by: PlayerColor | None
    resignation_offer: Resignation | None
    resignations: list[Resignation]
    is_crawford: bool
    cube_block_reason: str | None
    turn_history: list[TurnMoveResponse]
    move_history: list["TurnHistoryEntryResponse"] = Field(default_factory=list)
    winner: PlayerColor | None
    last_computer_roll: DiceRollModel | None = None
    last_computer_move: TurnMoveResponse | None = None
    post_move_analysis: "PostMoveAnalysisResponse | None" = None
    post_game_review: "PostGameReviewResponse | None" = None
    dice_proof: fair_dice.DiceProof | None = None
    opening_turns: list[int]
    game_results: list[GameResult] = Field(default_factory=list)


class RollDiceResponse(BaseModel):
    game_id: str
    player: PlayerColor
    dice_roll: DiceRollModel


class AnalyzePositionRequest(BaseModel):
    player: PlayerColor | None = None
    dice_roll: DiceRollModel | None = None


class EvaluationResultResponse(BaseModel):
    equity: float
    win_probability: float
    gammon_win_probability: float
    backgammon_win_probability: float
    lose_probability: float
    gammon_lose_probability: float
    backgammon_lose_probability: float


class MoveCandidateResponse(BaseModel):
    move: TurnMoveResponse
    resulting_board: BoardStateResponse
    evaluation: EvaluationResultResponse
    equity: float


class MoveAnalysisResponse(BaseModel):
    best_move: MoveCandidateResponse | None
    candidates: list[MoveCandidateResponse]
    ranking_method: str = ""
    rollout_used: bool = False
    rollout_candidates_scored: int = 0
    rollout_errors: list[str] | None = None
    opening_book_applied: bool = False


class CompactMovesResponse(BaseModel):
    # Each step is [source, destination]. Null means bar or borne off.
    sequences: list[list[tuple[int | None, int | None]]]


class LegalMovesResponse(BaseModel):
    moves: list[TurnMoveResponse]


class MoveQualityClass(str, Enum):
    GOOD = "GOOD"
    INACCURACY = "INACCURACY"
    ERROR = "ERROR"
    BLUNDER = "BLUNDER"


class MoveExplanationResponse(BaseModel):
    """Human-readable bullets describing why the best move beat the user's move.

    Generated by diffing structural features (points made, blots, prime length,
    pip count) and equity components (win/gammon/lose-gammon probabilities) of
    the two resulting positions. Good moves can include a positive takeaway.
    """

    best_reasons: list[str] = []
    your_drawbacks: list[str] = []


class PostMoveAnalysisResponse(BaseModel):
    best_move: TurnMoveResponse
    your_move: TurnMoveResponse
    best_equity: float
    your_equity: float
    equity_loss: float
    # Single-game win probabilities (0..1) from the engine evaluation,
    # used to surface "win % lost" alongside the abstract equity loss.
    best_win_probability: float = 0.0
    your_win_probability: float = 0.0
    classification: MoveQualityClass
    ranking_method: str = ""
    rollout_used: bool = False
    rollout_candidates_scored: int = 0
    rollout_errors: list[str] | None = None
    opening_book_applied: bool = False
    explanation: MoveExplanationResponse | None = None
    choice_count: int | None = None
    your_risk: HitRisk | None = None
    best_risk: HitRisk | None = None


class PracticeRequest(BaseModel):
    board_state: BoardStateResponse
    player: PlayerColor
    dice_roll: DiceRollModel
    moves: list[SingleCheckerMoveModel] | None = Field(default=None, max_length=4)
    score: ScoreResponse = ScoreResponse(WHITE=0, BLACK=0)
    match_length: Literal[1, 3, 5, 7, 9] = 1
    cube_value: Literal[1, 2, 4, 8, 16] = 1


class PracticeResult(CompactMovesResponse):
    analysis: MoveAnalysisResponse
    feedback: PostMoveAnalysisResponse | None


class TurnHistoryEntryResponse(BaseModel):
    player: PlayerColor
    dice_roll: DiceRollModel
    move_played: TurnMoveResponse
    board_before: BoardStateResponse
    board_after: BoardStateResponse
    analysis_result: PostMoveAnalysisResponse | None
    timestamp: str
    game_number: int
    match_length: int
    game_winner: PlayerColor | None = None
    points_won: int = 0
    score_before: ScoreResponse | None = None
    score_after: ScoreResponse | None = None
    cube_value: int | None = None


class WorstMoveResponse(BaseModel):
    turn_index: int
    player: PlayerColor
    move_played: TurnMoveResponse
    equity_loss: float
    classification: MoveQualityClass
    timestamp: str


class PostGameReviewResponse(BaseModel):
    total_moves: int
    good_moves: int
    inaccuracies: int
    errors: int
    blunders: int
    total_equity_lost: float
    average_equity_loss: float
    worst_move: WorstMoveResponse | None


def _serialize_dice_roll(dice_roll: DiceRoll | None) -> DiceRollModel | None:
    if dice_roll is None:
        return None

    return DiceRollModel(die_1=dice_roll.die_1, die_2=dice_roll.die_2)


def _serialize_single_move(move: SingleCheckerMove) -> SingleCheckerMoveResponse:
    return SingleCheckerMoveResponse(
        player=move.player,
        from_point=move.from_point,
        to_point=move.to_point,
        from_bar=move.from_bar,
        to_borne_off=move.to_borne_off,
    )


def _serialize_turn_move(turn_move: TurnMove) -> TurnMoveResponse:
    return TurnMoveResponse(
        player=turn_move.player,
        dice_roll=DiceRollModel(
            die_1=turn_move.dice_roll.die_1, die_2=turn_move.dice_roll.die_2
        ),
        moves=[_serialize_single_move(move) for move in turn_move.moves],
    )


def _serialize_board_state(board_state: BoardState) -> BoardStateResponse:
    return BoardStateResponse(
        points=[
            PointResponse(owner=point.owner, checker_count=point.checker_count)
            for point in board_state.points
        ],
        bar_counts=board_state.bar_counts,
        borne_off_counts=board_state.borne_off_counts,
    )


def _serialize_evaluation_result(
    evaluation: EvaluationResult,
) -> EvaluationResultResponse:
    return EvaluationResultResponse(
        equity=evaluation.equity,
        win_probability=evaluation.win_probability,
        gammon_win_probability=evaluation.gammon_win_probability,
        backgammon_win_probability=evaluation.backgammon_win_probability,
        lose_probability=evaluation.lose_probability,
        gammon_lose_probability=evaluation.gammon_lose_probability,
        backgammon_lose_probability=evaluation.backgammon_lose_probability,
    )


def _serialize_move_candidate(candidate: MoveCandidate) -> MoveCandidateResponse:
    return MoveCandidateResponse(
        move=_serialize_turn_move(candidate.move),
        resulting_board=_serialize_board_state(candidate.resulting_board),
        evaluation=_serialize_evaluation_result(candidate.evaluation),
        equity=candidate.equity,
    )


def _serialize_move_analysis_result(
    analysis: MoveAnalysisResult,
) -> MoveAnalysisResponse:
    return MoveAnalysisResponse(
        best_move=(
            _serialize_move_candidate(analysis.best_move)
            if analysis.best_move is not None
            else None
        ),
        candidates=[_serialize_move_candidate(candidate) for candidate in analysis.candidates],
        ranking_method=analysis.ranking_method,
        rollout_used=analysis.rollout_used,
        rollout_candidates_scored=analysis.rollout_candidates_scored,
        rollout_errors=analysis.rollout_errors,
        opening_book_applied=analysis.opening_book_applied,
    )


def _serialize_turn_history_entry(
    entry: TurnHistoryEntry, game: GameState, index: int,
) -> TurnHistoryEntryResponse:
    # Older snapshots could contain the next starting position instead of
    # the last bear-off. Recover the actual final board from that play.
    after = entry.board_after
    if (entry.board_before.borne_off_counts[entry.player] +
            sum(step.to_borne_off for step in entry.move_played.moves) == 15
            and after.borne_off_counts[entry.player] != 15):
        after = entry.board_before.copy()
        for move in entry.move_played.moves:
            after.apply_single_checker_move(move)
    winner = entry.player if after.borne_off_counts[entry.player] == 15 else None
    before = score = cube = None
    points = 0
    if entry.match_context:
        need, other, cube = entry.match_context
        white, black = (need, other) if entry.player == PlayerColor.WHITE else (other, need)
        before = ScoreResponse(WHITE=game.match_length - white, BLACK=game.match_length - black)
        score = before
        if winner:
            points = _calculate_game_points(after, winner, cube)
            score = before.model_copy(update={winner.value: getattr(before, winner.value) + points})
    return TurnHistoryEntryResponse(
        game_number=bisect_right(game.opening_turns, index),
        match_length=game.match_length,
        game_winner=winner,
        points_won=points,
        score_before=before,
        score_after=score,
        cube_value=cube,
        player=entry.player,
        dice_roll=_serialize_dice_roll(entry.dice_roll),
        move_played=_serialize_turn_move(entry.move_played),
        board_before=_serialize_board_state(entry.board_before),
        board_after=_serialize_board_state(after),
        analysis_result=entry.analysis_result,
        timestamp=entry.timestamp.isoformat(),
    )


def _game_results(game: GameState, turns: list[TurnHistoryEntryResponse]) -> list[GameResult]:
    """Cube passes and resignations end a game without a checker turn."""
    results = []
    for turn in turns:
        if turn.game_winner and turn.cube_value and turn.score_before and turn.score_after:
            multiplier = turn.points_won // turn.cube_value
            results.append(GameResult(
                game_number=turn.game_number, game_winner=turn.game_winner,
                points_won=turn.points_won, score_before=turn.score_before,
                score_after=turn.score_after, cube_value=turn.cube_value,
                reason={1: "single", 2: "gammon", 3: "backgammon"}[multiplier],
            ))
    for decision in game.cube_history:
        if decision.response == "pass":
            before = ScoreResponse(WHITE=decision.score_white, BLACK=decision.score_black)
            color = decision.player.value
            results.append(GameResult(
                game_number=decision.game_number, game_winner=decision.player,
                points_won=decision.cube_value, score_before=before,
                score_after=before.model_copy(update={color: getattr(before, color) + decision.cube_value}),
                cube_value=decision.cube_value, reason="pass",
            ))
    by_number = {result.game_number: result for result in results}
    for offer in game.resignations:
        previous = by_number.get(offer.game_number - 1)
        if not previous and offer.game_number > 1:
            continue  # A legacy snapshot is missing earlier scores.
        before = previous.score_after if previous else ScoreResponse(WHITE=0, BLACK=0)
        winner = BoardState.opponent(offer.player)
        by_number[offer.game_number] = GameResult(
            game_number=offer.game_number, game_winner=winner, points_won=offer.points,
            score_before=before, cube_value=offer.points // offer.multiplier, reason="resignation",
            score_after=before.model_copy(update={winner.value: getattr(before, winner.value) + offer.points}),
        )
    return [by_number[i] for i in sorted(by_number)]


def _compute_post_game_review(game: GameState) -> PostGameReviewResponse | None:
    if game.winner is None:
        return None

    history = GAME_MOVE_HISTORY.get(game.game_id, [])
    human_analyzed_entries = [
        (index, entry)
        for index, entry in enumerate(history)
        if entry.analysis_result is not None
        and not (game.mode == GameMode.VS_COMPUTER and entry.player == COMPUTER_PLAYER)
    ]

    if not human_analyzed_entries:
        return PostGameReviewResponse(
            total_moves=len(history),
            good_moves=0,
            inaccuracies=0,
            errors=0,
            blunders=0,
            total_equity_lost=0.0,
            average_equity_loss=0.0,
            worst_move=None,
        )

    good_moves = 0
    inaccuracies = 0
    errors = 0
    blunders = 0
    total_equity_lost = 0.0
    worst: tuple[int, TurnHistoryEntry] | None = None

    for index, entry in human_analyzed_entries:
        analysis = entry.analysis_result
        if analysis is None:
            continue
        total_equity_lost += analysis.equity_loss
        if analysis.classification == MoveQualityClass.GOOD:
            good_moves += 1
        elif analysis.classification == MoveQualityClass.INACCURACY:
            inaccuracies += 1
        elif analysis.classification == MoveQualityClass.ERROR:
            errors += 1
        elif analysis.classification == MoveQualityClass.BLUNDER:
            blunders += 1

        if worst is None or analysis.equity_loss > (worst[1].analysis_result.equity_loss):  # type: ignore[union-attr]
            worst = (index, entry)

    average_equity_loss = total_equity_lost / len(human_analyzed_entries)
    worst_move_response: WorstMoveResponse | None = None
    if worst is not None and worst[1].analysis_result is not None:
        worst_entry = worst[1]
        worst_analysis = worst_entry.analysis_result
        worst_move_response = WorstMoveResponse(
            turn_index=worst[0] + 1,
            player=worst_entry.player,
            move_played=_serialize_turn_move(worst_entry.move_played),
            equity_loss=worst_analysis.equity_loss,
            classification=worst_analysis.classification,
            timestamp=worst_entry.timestamp.isoformat(),
        )

    return PostGameReviewResponse(
        total_moves=len(history),
        good_moves=good_moves,
        inaccuracies=inaccuracies,
        errors=errors,
        blunders=blunders,
        total_equity_lost=total_equity_lost,
        average_equity_loss=average_equity_loss,
        worst_move=worst_move_response,
    )


def _serialize_game_state(
    game: GameState, post_move_analysis: PostMoveAnalysisResponse | None = None
) -> GameStateResponse:
    openings = [
        game.roll_index(turn, number) for number, turn in enumerate(game.opening_turns, 1)
    ]
    session = ONLINE_GAME_SESSIONS.get(game.game_id)
    history = [
        _serialize_turn_history_entry(entry, game, index)
        for index, entry in enumerate(GAME_MOVE_HISTORY.get(game.game_id, []))
    ]
    return GameStateResponse(
        game_id=game.game_id,
        mode=game.mode,
        players=session.players if session else {},
        rating_result=session.rating_result if session else None,
        computer_difficulty=game.computer_difficulty,
        board_state=_serialize_board_state(game.board_state),
        current_turn=game.current_turn,
        computer_turn_phase=game.computer_turn_phase,
        turn_number=game.turn_number,
        current_dice_roll=_serialize_dice_roll(game.current_dice_roll),
        match_length=game.match_length,
        score=ScoreResponse(WHITE=game.score_white, BLACK=game.score_black),
        cube_value=game.cube_value,
        cube_owner=game.cube_owner,
        cube_offered_by=game.cube_offered_by,
        resignation_offer=game.resignation_offer,
        resignations=game.resignations,
        is_crawford=game.is_crawford,
        cube_block_reason=game.cube_block_reason(game.current_turn),
        turn_history=[_serialize_turn_move(turn) for turn in game.turn_history],
        move_history=history,
        game_results=_game_results(game, history),
        winner=game.winner,
        last_computer_roll=_serialize_dice_roll(game.last_computer_roll),
        last_computer_move=(
            _serialize_turn_move(game.last_computer_move)
            if game.last_computer_move is not None
            else None
        ),
        post_move_analysis=post_move_analysis,
        post_game_review=_compute_post_game_review(game),
        opening_turns=openings,
        dice_proof=(
            game.dice_sequence.proof(openings, finished=game.winner is not None)
            if game.dice_sequence else None
        ),
    )


_match_json = TypeAdapter(tuple[GameState, list[TurnHistoryEntry], OnlineGameSession | None])
_lobby_json = TypeAdapter(OnlineLobby)


def _save_game(game: GameState) -> None:
    _save_snapshot(game)
    if game.winner and app.state.rollouts is not None:
        # A full queue or unavailable analysis disk must never undo a win.
        try:
            jobs = _automatic_rollouts(game, GAME_MOVE_HISTORY.get(game.game_id, []))
            if jobs:
                app.state.rollouts.enqueue(game.game_id, jobs)
        except Exception:
            logging.getLogger(__name__).exception("Could not queue post-match review")


def _save_snapshot(game: GameState) -> None:
    session = ONLINE_GAME_SESSIONS.get(game.game_id)
    if game.winner and session and len(session.players) == 2 and not session.rating_result:
        session.rating_result = ratings.record_match(
            game.game_id, session.players[PlayerColor.WHITE].id, session.players[PlayerColor.BLACK].id,
            game.score_white, game.score_black, game.winner.value,
        )
    rated = session and len(session.players) == 2
    if SNAPSHOTS is None and not rated:
        return
    state = (game, GAME_MOVE_HISTORY[game.game_id], session)
    records = {f"game:{game.game_id}": _match_json.dump_json(state)}
    room = None
    if session:
        lobby = _find_lobby(session.lobby_code)
        if lobby and lobby.game_id == game.game_id:
            records[f"lobby:{lobby.lobby_code}"] = _lobby_json.dump_json(lobby)
            if rated:
                room = rooms.active_room(lobby.lobby_code, session.players, game).row()
    rooms.store(SNAPSHOTS).save(records, room=room)


def _find_game(game_id: str) -> GameState | None:
    # Two phones can be the first to reconnect at the same time. Both must
    # get the same live object, including its history and private player IDs.
    with _restore_lock:
        game = IN_MEMORY_GAMES.get(game_id)
        if game is None:
            data = rooms.store(SNAPSHOTS).load(f"game:{game_id}")
            if data is not None:
                game, history, session = _match_json.validate_json(data)
                if b'"cube_history"' not in data and (
                    game.turn_history or game.cube_offered_by or game.cube_value > 1
                    or game.score_white or game.score_black
                ):
                    game.cube_history_complete = False
                if b'"crawford_used"' not in data:
                    _restore_legacy_crawford(game, history)
                # A monotonic deadline from the previous process is meaningless.
                if game.computer_turn_ready_at is not None:
                    game.computer_turn_ready_at = 0.0
                GAME_MOVE_HISTORY[game_id] = history
                if session:
                    ONLINE_GAME_SESSIONS[game_id] = session
                IN_MEMORY_GAMES[game_id] = game
        return game


def _restore_legacy_crawford(game: GameState, history: list[TurnHistoryEntry]) -> None:
    """Recover a first one-away game without undoing any existing cube action."""
    scores = game.score_white, game.score_black
    if game.match_length == 1 or max(scores) != game.match_length - 1:
        return
    game.crawford_used = True
    if min(scores) == max(scores) or game.cube_value > 1 or game.cube_offered_by:
        return
    game.is_crawford = not any(
        entry.match_context and 1 in entry.match_context[:2]
        for entry in history[:game.opening_turns[-1]]
    )


def _find_lobby(code: str) -> OnlineLobby | None:
    code = code.upper()
    with _restore_lock:
        lobby = ONLINE_LOBBIES.get(code)
        if lobby and lobby.invite_deadline is not None and lobby.invite_deadline <= monotonic():
            del ONLINE_LOBBIES[code]
            return None
        if lobby is None:
            data = rooms.store(SNAPSHOTS).load(f"lobby:{code}")
            if data is not None:
                lobby = ONLINE_LOBBIES[code] = _lobby_json.validate_json(data)
        if lobby and lobby.async_until is not None and lobby.async_until <= time():
            rooms.store(SNAPSHOTS).remove_invite(code)
            del ONLINE_LOBBIES[code]
            return None
        return lobby


def _get_game_or_404(game_id: str) -> GameState:
    game = _find_game(game_id)
    if game is None:
        raise HTTPException(status_code=404, detail=f"Game '{game_id}' was not found.")
    return game


def _generate_lobby_code() -> str:
    alphabet = ascii_uppercase + digits
    for _ in range(200):
        code = "".join(choices(alphabet, k=6))
        if _find_lobby(code) is None:
            return code
    raise HTTPException(status_code=500, detail="Could not generate unique lobby code.")


def _create_online_game_from_lobby(
    lobby: OnlineLobby, guest_seed: str | None, guest: accounts.User | None
) -> OnlineGameSession:
    if lobby.guest_player_id is None:
        raise HTTPException(status_code=400, detail="Cannot create game without second player.")

    if lobby.host and guest:
        lobby.host, guest = accounts.match_players(lobby.host.id, guest.id)
    game_id = str(uuid4())
    game = GameState.new_game(
        game_id=game_id,
        mode=GameMode.ONLINE_MULTIPLAYER,
        match_length=lobby.match_length,
    )
    if lobby.dice_sequence and guest_seed:
        game.dice_sequence = replace(
            lobby.dice_sequence, client_seed=f"{lobby.dice_sequence.client_seed}:{guest_seed}"
        )
    _initialize_opening_roll(game)
    IN_MEMORY_GAMES[game_id] = game
    GAME_MOVE_HISTORY[game_id] = []

    session = OnlineGameSession(
        game_id=game_id,
        lobby_code=lobby.lobby_code,
        white_player_id=lobby.host_player_id,
        black_player_id=lobby.guest_player_id,
    )
    if lobby.host:
        session.players[PlayerColor.WHITE] = lobby.host
    if guest:
        session.players[PlayerColor.BLACK] = guest
    ONLINE_GAME_SESSIONS[game_id] = session
    lobby.game_id = game_id
    lobby.invite_deadline = None
    lobby.async_until = None
    _save_game(game)
    return session


def _require_online_player(
    game: GameState, player_id: str | None, user: accounts.User | None, require_current_turn: bool = False
) -> PlayerColor:
    session = ONLINE_GAME_SESSIONS.get(game.game_id)
    if session is None:
        raise HTTPException(
            status_code=400,
            detail="Online multiplayer session data is missing for this game.",
        )
    if not player_id:
        raise HTTPException(
            status_code=400,
            detail="player_id is required for online multiplayer actions.",
        )

    if player_id == session.white_player_id:
        color = PlayerColor.WHITE
    elif player_id == session.black_player_id:
        color = PlayerColor.BLACK
    else:
        raise HTTPException(status_code=403, detail="player_id is not a participant in this game.")

    account = session.players.get(color)
    if account and (not user or account.id != user.id):
        raise HTTPException(403, "Sign in with the account that started this match.")
    if require_current_turn and color != game.current_turn:
        raise HTTPException(
            status_code=403,
            detail=f"It is currently {game.current_turn.value}'s turn.",
        )
    return color


def _dice_rolls_match(left: DiceRollModel, right: DiceRoll) -> bool:
    return sorted([left.die_1, left.die_2]) == sorted([right.die_1, right.die_2])


def _classify_equity_loss(equity_loss: float) -> MoveQualityClass:
    if equity_loss <= 0.020:
        return MoveQualityClass.GOOD
    if equity_loss <= 0.050:
        return MoveQualityClass.INACCURACY
    if equity_loss <= 0.100:
        return MoveQualityClass.ERROR
    return MoveQualityClass.BLUNDER


def _score_for(game: GameState, player: PlayerColor) -> int:
    return game.score_white if player == PlayerColor.WHITE else game.score_black


def _set_score_for(game: GameState, player: PlayerColor, value: int) -> None:
    if player == PlayerColor.WHITE:
        game.score_white = value
    else:
        game.score_black = value


def _is_in_home_board_for(winner: PlayerColor, point_number: int) -> bool:
    if winner == PlayerColor.WHITE:
        return 1 <= point_number <= 6
    return 19 <= point_number <= 24


def _calculate_game_points(board: BoardState, winner: PlayerColor, cube_value: int) -> int:
    loser = BoardState.opponent(winner)
    if board.borne_off_counts[loser] > 0:
        return cube_value

    has_loser_checker_in_winner_home = any(
        point.owner == loser
        and point.checker_count > 0
        and _is_in_home_board_for(winner, index + 1)
        for index, point in enumerate(board.points)
    )
    if board.bar_counts[loser] > 0 or has_loser_checker_in_winner_home:
        return cube_value * 3
    return cube_value * 2


def _start_next_game_in_match(game: GameState, starting_player: PlayerColor) -> None:
    game.board_state = BoardState.initial()
    game.current_turn = starting_player
    game.current_dice_roll = None
    game.start_next_cube_game()
    game.computer_turn_phase = ComputerTurnPhase.IDLE if game.mode == GameMode.VS_COMPUTER else None
    game.computer_turn_ready_at = None
    game.pending_computer_turn = None
    game.last_computer_roll = None
    game.last_computer_move = None
    game.opening_turns.append(len(game.turn_history))
    _initialize_opening_roll(game)


def _award_game(game: GameState, winner: PlayerColor, points: int) -> None:
    _set_score_for(game, winner, _score_for(game, winner) + points)
    if _score_for(game, winner) < game.match_length:
        _start_next_game_in_match(game, starting_player=winner)
        return
    game.winner = winner
    game.current_dice_roll = None
    game.cube_offered_by = None
    game.computer_turn_phase = ComputerTurnPhase.IDLE if game.mode == GameMode.VS_COMPUTER else None
    game.computer_turn_ready_at = None
    game.pending_computer_turn = None


def _draw_pair(game: GameState, *, opening: bool = False) -> tuple[int, int]:
    if game.dice_sequence:
        index = game.roll_index(len(game.turn_history), len(game.opening_turns))
        return game.dice_sequence.pair(index, opening=opening)
    while True:
        pair = (randint(1, 6), randint(1, 6))
        if not opening or pair[0] != pair[1]:
            return pair


def _roll_for_turn(game: GameState) -> DiceRoll:
    # Commit the choice only after a successful draw, before the dice enter
    # game state. The automatic opening roll never involves a cube decision.
    roll = DiceRoll(*_draw_pair(game))
    game.record_cube_decision()
    return roll


def _initialize_opening_roll(game: GameState) -> None:
    """Roll-off for first turn: higher die starts, and that roll is the opening turn roll."""
    white_open, black_open = _draw_pair(game, opening=True)

    if white_open > black_open:
        game.current_turn = PlayerColor.WHITE
        game.current_dice_roll = DiceRoll(die_1=white_open, die_2=black_open)
    else:
        game.current_turn = PlayerColor.BLACK
        game.current_dice_roll = DiceRoll(die_1=black_open, die_2=white_open)

    if game.mode == GameMode.VS_COMPUTER:
        game.computer_turn_phase = ComputerTurnPhase.IDLE
        game.computer_turn_ready_at = None
        game.pending_computer_turn = None


def _prepare_computer_pending_turn(game: GameState) -> None:
    if game.current_dice_roll is None:
        return
    legal_turn_moves = game.board_state.generate_legal_turn_moves(
        player=game.current_turn,
        dice_roll=game.current_dice_roll,
        deduplicate_final_states=False,
    )
    if not legal_turn_moves:
        game.pending_computer_turn = TurnMove(
            player=game.current_turn,
            dice_roll=game.current_dice_roll,
            moves=[],
        )
    else:
        game.pending_computer_turn = _choose_computer_turn(
            game=game,
            legal_turn_moves=legal_turn_moves,
        )


def _match_adjusted_equity(
    evaluation: EvaluationResult,
    *,
    cube_value: int,
    points_to_win_player: int,
    points_to_win_opponent: int,
) -> float:
    base = evaluation.equity
    gammon_win = evaluation.gammon_win_probability + (
        evaluation.backgammon_win_probability * 0.5
    )
    gammon_lose = evaluation.gammon_lose_probability + (
        evaluation.backgammon_lose_probability * 0.5
    )
    win_edge = evaluation.win_probability - evaluation.lose_probability

    # Keep proxy conservative so we don't overpower the base engine evaluation.
    if points_to_win_player <= cube_value:
        # At (or very near) match-point for player: prioritize plain wins.
        return base + (0.035 * win_edge) - (0.020 * gammon_lose)
    if points_to_win_opponent <= cube_value:
        # Opponent near match-point: avoid volatile losses a bit more.
        return base + (0.020 * win_edge) - (0.030 * gammon_lose) + (0.010 * gammon_win)
    return base + (0.012 * win_edge) + (0.010 * gammon_win) - (0.010 * gammon_lose)


def _single_win_decides_match(game: GameState) -> bool:
    """Either player wins the match with an ordinary win at the current cube."""
    return min(game.score_white, game.score_black) + game.cube_value >= game.match_length


def _win_only_evaluation(
    evaluation: EvaluationResult, after: BoardState, player: PlayerColor
) -> EvaluationResult:
    # The heuristic evaluator can assign tiny, unequal chances to positions
    # already decided on the board. Check the mover's win before the next roll.
    win = evaluation.win_probability
    opponent = BoardState.opponent(player)
    last_point = 24 if opponent == PlayerColor.BLACK else 1
    if after.borne_off_counts[player] == 15:
        win = 1.0
    elif after.borne_off_counts[opponent] == 14 and after.get_point(last_point).owner == opponent:
        win = 0.0
    return replace(evaluation, win_probability=win, lose_probability=1 - win, equity=2 * win - 1)


def _should_apply_match_proxy(
    game: GameState, *, points_to_win_player: int, points_to_win_opponent: int
) -> bool:
    # A one-point match has an exact win-only valuation.
    if game.match_length <= 1:
        return False

    # Use match-aware checker-play proxy only when one side is near match end.
    # Applying it too early (for example 0-0 to 5 with cube=2) can distort
    # rankings compared to engine checker-play evaluations.
    if (
        points_to_win_player > game.cube_value
        and points_to_win_opponent > game.cube_value
    ):
        return False

    return True


def _apply_match_context_to_analysis(
    analysis: MoveAnalysisResult, game: GameState, player: PlayerColor
) -> MoveAnalysisResult:
    player_need = max(1, game.match_length - _score_for(game, player))
    opponent_need = max(1, game.match_length - _score_for(game, BoardState.opponent(player)))
    win_only = _single_win_decides_match(game)
    if not win_only and not _should_apply_match_proxy(
        game,
        points_to_win_player=player_need,
        points_to_win_opponent=opponent_need,
    ):
        return analysis

    adjusted: list[MoveCandidate] = []
    for candidate in analysis.candidates:
        evaluation = candidate.evaluation
        if win_only:
            # A win is +1 and a loss is -1, regardless of gammons. Use the
            # same scale for native, rollout and heuristic candidates.
            evaluation = _win_only_evaluation(evaluation, candidate.resulting_board, player)
            adjusted_equity = evaluation.equity
        else:
            adjusted_equity = _match_adjusted_equity(
                evaluation,
                cube_value=game.cube_value,
                points_to_win_player=player_need,
                points_to_win_opponent=opponent_need,
            )
        adjusted.append(replace(candidate, evaluation=evaluation, equity=adjusted_equity))
    adjusted.sort(key=lambda c: c.equity, reverse=True)
    method = "Ranked by win probability" if win_only else "Match-aware proxy applied"
    return replace(
        analysis,
        best_move=adjusted[0] if adjusted else None,
        candidates=adjusted,
        ranking_method=(
            f"{analysis.ranking_method} | {method} (to {game.match_length}, "
            f"score {_score_for(game, player)}-{_score_for(game, BoardState.opponent(player))}, "
            f"cube {game.cube_value})."
        ),
    )




def _made_points(board: BoardState, player: PlayerColor) -> set[int]:
    return {i for i, p in enumerate(board.points, 1) if p.owner == player and p.checker_count >= 2}


def _play_reasons(
    before: BoardState, after: BoardState, player: PlayerColor, risk: HitRisk
) -> list[str]:
    """Give feedback about the actual play, even when another order ranked first."""
    opponent = BoardState.opponent(player)
    if after.borne_off_counts[player] == 15:
        return ["You took your last checker off and won the game."]
    if not risk.contact:
        finishes = bearoff.finishing_rolls(after, player)
        if finishes == 36:
            return ["Every roll can take off your remaining checkers if you get another turn."]
        if finishes:
            return [f"You can finish on {finishes} of 36 rolls if you get another turn."]
        return [f"Both sides have passed each other. You have {_pip_count(after, player)} pips left to race."]
    reasons = []
    if after.bar_counts[opponent] > before.bar_counts[opponent]:
        reasons.append("Your hit puts a checker on the bar. Your opponent must re-enter before moving other checkers.")
    points = _made_points(after, player) - _made_points(before, player)
    if points:
        point = min(points) if player == PlayerColor.WHITE else max(points)
        reasons.append(f"Two or more checkers on point {point} stop your opponent from landing there.")
    if before.bar_counts[player] and not after.bar_counts[player]:
        reasons.append("You cleared the bar, so your other checkers are free to move.")
    if not risk.hit_count:
        reasons.append("Your opponent cannot hit any of your checkers on the next roll.")
    if after.borne_off_counts[player] > before.borne_off_counts[player]:
        reasons.append(f"You now have {15 - after.borne_off_counts[player]} checkers left to bear off.")
    return reasons or [f"You advanced {_pip_count(before, player) - _pip_count(after, player)} pips."]


def _build_explanation(
    before: BoardState,
    your_board: BoardState,
    best_board: BoardState,
    your_eval: EvaluationResult,
    best_eval: EvaluationResult,
    player: PlayerColor,
    your_risk: HitRisk,
    best_risk: HitRisk,
    win_only: bool,
) -> MoveExplanationResponse:
    """Describe differences between plays, avoiding tactical advice after contact ends."""
    reasons: list[str] = []
    drawbacks: list[str] = []
    opponent = BoardState.opponent(player)
    if best_board.borne_off_counts[player] == 15:
        reasons.append("The recommended play takes off your last checker and wins immediately.")
    elif not best_risk.contact:
        if your_risk.contact:
            reasons.append("This play takes your last checker past the opponent. Neither side can hit again.")
        else:
            best_finish = bearoff.finishing_rolls(best_board, player)
            your_finish = bearoff.finishing_rolls(your_board, player)
            if best_finish and your_finish is not None and best_finish > your_finish:
                reasons.append(
                    f"If you get another turn, you can finish on {best_finish} of 36 rolls "
                    f"instead of {your_finish}."
                )
        distance = _pip_count(your_board, player) - _pip_count(best_board, player)
        if distance > 0:
            reasons.append(f"This leaves {distance} fewer {'pip' if distance == 1 else 'pips'} in the race.")
        extra_off = best_board.borne_off_counts[player] - your_board.borne_off_counts[player]
        if extra_off > 0:
            reasons.append(f"This takes off {extra_off} more {'checker' if extra_off == 1 else 'checkers'}.")
    else:
        if best_board.bar_counts[opponent] > your_board.bar_counts[opponent]:
            reasons.append("The hit sends a checker to the bar. Your opponent must re-enter before moving other checkers.")
        best_points = _made_points(best_board, player)
        secured = best_points - _made_points(your_board, player)
        if secured:
            point = min(secured) if player == PlayerColor.WHITE else max(secured)
            verb = "Keeps" if point in _made_points(before, player) else "Secures"
            reasons.append(f"{verb} point {point} with at least two checkers, blocking your opponent from landing there.")
        longest = max((len(list(run)) for held, run in groupby(
            i in best_points for i in range(1, 25)
        ) if held), default=0)
        if longest >= 4 and secured:
            reasons.append(f"Your longest row of blocked points is {longest} points wide.")
    if your_risk.hit_count > best_risk.hit_count:
        drawbacks.append(
            f"Your opponent can hit on {your_risk.hit_count} of 36 rolls "
            f"compared with {best_risk.hit_count} after the recommended play."
        )
    if not win_only:
        gain = best_eval.gammon_win_probability - your_eval.gammon_win_probability
        if gain >= 0.03:
            reasons.append(f"The chance of winning a gammon rises by about {gain * 100:.0f} percentage points.")
        loss = your_eval.gammon_lose_probability - best_eval.gammon_lose_probability
        if loss >= 0.03:
            drawbacks.append(f"The risk of losing a gammon rises by about {loss * 100:.0f} percentage points.")
    win_delta = best_eval.win_probability - your_eval.win_probability
    if win_delta >= 0.01:
        drawbacks.append(f"Your estimated chance to win the game falls by about {win_delta * 100:.1f} percentage points.")
    return MoveExplanationResponse(best_reasons=reasons[:3], your_drawbacks=drawbacks[:3])


def _build_post_move_analysis(
    board_state_before_move: BoardState,
    dice_roll: DiceRoll,
    player: PlayerColor,
    your_move: TurnMove,
    game: GameState,
    ranked: MoveAnalysisResult | None = None,
) -> PostMoveAnalysisResponse:
    if not your_move.moves:
        return PostMoveAnalysisResponse(
            best_move=_serialize_turn_move(your_move),
            your_move=_serialize_turn_move(your_move),
            best_equity=0.0,
            your_equity=0.0,
            equity_loss=0.0,
            classification=MoveQualityClass.GOOD,
            ranking_method="Forced pass (no legal moves available).",
            choice_count=1,
            rollout_used=False,
            rollout_candidates_scored=0,
            rollout_errors=None,
            opening_book_applied=False,
        )

    win_only = _single_win_decides_match(game)
    if ranked is None:
        ranked = ENGINE.rank_moves(
            board_state_before_move=board_state_before_move,
            dice_roll=dice_roll,
            player_color=player,
            deduplicate_final_states=True,
            win_only=win_only,
        )
        ranked = _apply_match_context_to_analysis(ranked, game=game, player=player)

    if not ranked.candidates or ranked.best_move is None:
        return PostMoveAnalysisResponse(
            best_move=_serialize_turn_move(your_move),
            your_move=_serialize_turn_move(your_move),
            best_equity=0.0,
            your_equity=0.0,
            equity_loss=0.0,
            classification=MoveQualityClass.GOOD,
        )

    user_resulting_board = board_state_before_move.copy()
    for move in your_move.moves:
        user_resulting_board.apply_single_checker_move(move)

    user_candidate = next(
        (
            candidate
            for candidate in ranked.candidates
            if candidate.move.moves == your_move.moves
        ),
        None,
    )
    if user_candidate is None:
        # Native GNUBG ranking collapses some move-order variants that reach the
        # same final position. Match by resulting board before falling back to a
        # fresh position eval so equity-loss stays consistent with the candidate list.
        user_signature = user_resulting_board.signature()
        user_candidate = next(
            (
                candidate
                for candidate in ranked.candidates
                if candidate.resulting_board.signature() == user_signature
            ),
            None,
        )

    if user_candidate is None:
        # After the move the opponent is on roll, just as in the ranked list.
        opponent_eval = ENGINE.evaluate_position(user_resulting_board, BoardState.opponent(player))
        user_eval = GnuBgEngine._flip_post_move_eval(opponent_eval)
        if win_only:
            user_eval = _win_only_evaluation(user_eval, user_resulting_board, player)
        user_equity = user_eval.equity
    else:
        user_eval = user_candidate.evaluation
        user_equity = user_candidate.equity

    best_equity = ranked.best_move.equity
    equity_loss = max(0.0, best_equity - user_equity)
    classification = _classify_equity_loss(equity_loss)

    explanation: MoveExplanationResponse | None = None
    your_risk = best_risk = None
    if not (game.mode == GameMode.VS_COMPUTER and player == COMPUTER_PLAYER):
        best_board = ranked.best_move.resulting_board
        your_risk = hit_risk(user_resulting_board, player)
        best_risk = hit_risk(best_board, player)
        if classification != MoveQualityClass.GOOD:
            explanation = _build_explanation(
                board_state_before_move, user_resulting_board, best_board,
                user_eval, ranked.best_move.evaluation, player, your_risk, best_risk, win_only,
            )
        elif len(ranked.candidates) > 1 and user_eval.win_probability > 0:
            reasons = _play_reasons(board_state_before_move, user_resulting_board, player, your_risk)
            explanation = MoveExplanationResponse(best_reasons=reasons[:2])

    return PostMoveAnalysisResponse(
        best_move=_serialize_turn_move(ranked.best_move.move),
        your_move=_serialize_turn_move(your_move),
        best_equity=best_equity,
        your_equity=user_equity,
        equity_loss=equity_loss,
        best_win_probability=ranked.best_move.evaluation.win_probability,
        your_win_probability=user_eval.win_probability,
        classification=classification,
        choice_count=len(ranked.candidates),
        your_risk=your_risk,
        best_risk=best_risk,
        ranking_method=ranked.ranking_method,
        rollout_used=ranked.rollout_used,
        rollout_candidates_scored=ranked.rollout_candidates_scored,
        rollout_errors=ranked.rollout_errors,
        opening_book_applied=ranked.opening_book_applied,
        explanation=explanation,
    )


def _apply_turn_and_advance(game: GameState, turn_move: TurnMove) -> BoardState:
    for move in turn_move.moves:
        game.board_state.apply_single_checker_move(move)

    game.turn_history.append(turn_move)
    game.current_dice_roll = None
    if turn_move.player == COMPUTER_PLAYER:
        game.last_computer_move = turn_move

    after = game.board_state.copy()
    if after.borne_off_counts[turn_move.player] >= 15:
        points_won = _calculate_game_points(game.board_state, turn_move.player, game.cube_value)
        _award_game(game, turn_move.player, points_won)
        return after

    game.current_turn = BoardState.opponent(game.current_turn)
    game.turn_number += 1
    return after


def _turn_context(game: GameState) -> tuple[int, int, int]:
    return (
        game.match_length - _score_for(game, game.current_turn),
        game.match_length - _score_for(game, BoardState.opponent(game.current_turn)),
        game.cube_value,
    )


def _record_turn_history_entry(
    *,
    game: GameState,
    player: PlayerColor,
    dice_roll: DiceRoll,
    move_played: TurnMove,
    board_before: BoardState,
    board_after: BoardState,
    analysis_result: PostMoveAnalysisResponse | None,
    match_context: tuple[int, int, int],
) -> None:
    history = GAME_MOVE_HISTORY.setdefault(game.game_id, [])
    history.append(
        TurnHistoryEntry(
            player=player,
            dice_roll=dice_roll,
            move_played=move_played,
            board_before=board_before,
            board_after=board_after,
            analysis_result=analysis_result,
            timestamp=datetime.now(UTC),
            match_context=match_context,
        )
    )


def _thinking_delay_for_difficulty(difficulty: ComputerDifficulty) -> float:
    return 0.25 if difficulty == ComputerDifficulty.BEGINNER else 0.35


# Start the deeper review while the dice are on screen. Futures belong to
# this process only. A restored turn still has its chosen play and can be
# graded on demand without rolling or choosing again.
_review_workers = ThreadPoolExecutor(max_workers=2, thread_name_prefix="computer-review")
_pending_reviews: dict[str, tuple[TurnMove, Future[PostMoveAnalysisResponse]]] = {}


def _grade_play(game: GameState, play: TurnMove) -> PostMoveAnalysisResponse:
    return _build_post_move_analysis(
        board_state_before_move=game.board_state,
        dice_roll=play.dice_roll,
        player=play.player,
        your_move=play,
        game=game,
    )


def _prepare_computer_play(game: GameState) -> None:
    _prepare_computer_pending_turn(game)
    play = game.pending_computer_turn
    if play is None or not play.moves:
        return
    before = replace(game, board_state=game.board_state.copy())
    _pending_reviews[game.game_id] = (play, _review_workers.submit(_grade_play, before, play))


def _computer_review(game: GameState, play: TurnMove) -> PostMoveAnalysisResponse | None:
    pending = _pending_reviews.pop(game.game_id, None)
    try:
        if pending and pending[0] is play:
            return pending[1].result()
        return _grade_play(game, play)
    except Exception:
        # Never strand a committed roll or count a failed review as perfect.
        logging.getLogger(__name__).exception("Could not grade computer turn")
        return None


def _progress_computer_turn(game: GameState) -> None:
    if game.mode != GameMode.VS_COMPUTER or game.winner or game.cube_offered_by or game.resignation_offer:
        return

    # GET, legal-move polling and /computer/step can overlap during ranking.
    # One owner advances a given game. Other games can proceed independently.
    with _restore_lock:
        if game.game_id in _advancing:
            return
        _advancing.add(game.game_id)
    try:
        before = game.computer_turn_phase, game.cube_offered_by, game.resignation_offer
        _advance_computer_phase(game)
        if (game.computer_turn_phase, game.cube_offered_by, game.resignation_offer) != before:
            _save_game(game)
    finally:
        with _restore_lock:
            _advancing.discard(game.game_id)


def _advance_computer_phase(game: GameState) -> None:
    if game.current_turn != COMPUTER_PLAYER:
        if game.computer_turn_phase == ComputerTurnPhase.MOVED:
            ready_at = game.computer_turn_ready_at
            if ready_at is not None and monotonic() >= ready_at:
                game.computer_turn_phase = ComputerTurnPhase.IDLE
                game.computer_turn_ready_at = None
        return

    now = monotonic()
    phase = game.computer_turn_phase or ComputerTurnPhase.IDLE

    if phase == ComputerTurnPhase.IDLE:
        if game.current_dice_roll is None:
            offer = computer_resignation(game)
            if offer:
                game.resignation_offer = offer
                return
            if game.cube_block_reason(COMPUTER_PLAYER) is None and decide_cube(game) == "offer":
                game.cube_offered_by = COMPUTER_PLAYER
                return
            game.computer_turn_phase = ComputerTurnPhase.ROLLING
            game.current_dice_roll = _roll_for_turn(game)
            game.last_computer_roll = game.current_dice_roll
            _prepare_computer_play(game)
            game.computer_turn_ready_at = now + COMPUTER_ROLL_DISPLAY_SECONDS
            return

        # Opening roll already present for this turn: skip extra auto-roll.
        game.last_computer_roll = game.current_dice_roll
        _prepare_computer_play(game)
        difficulty = game.computer_difficulty or ComputerDifficulty.BEGINNER
        game.computer_turn_phase = ComputerTurnPhase.THINKING
        game.computer_turn_ready_at = now + _thinking_delay_for_difficulty(difficulty)
        return

    ready_at = game.computer_turn_ready_at
    if ready_at is not None and now < ready_at:
        return

    if phase == ComputerTurnPhase.ROLLING:
        difficulty = game.computer_difficulty or ComputerDifficulty.BEGINNER
        game.computer_turn_phase = ComputerTurnPhase.THINKING
        game.computer_turn_ready_at = now + _thinking_delay_for_difficulty(difficulty)
        return

    if phase == ComputerTurnPhase.THINKING:
        if game.current_dice_roll is None:
            return

        chosen_turn = game.pending_computer_turn or TurnMove(
            player=game.current_turn,
            dice_roll=game.current_dice_roll,
            moves=[],
        )
        board_before = game.board_state.copy()
        context = _turn_context(game)
        dice_roll_before = DiceRoll(
            die_1=game.current_dice_roll.die_1,
            die_2=game.current_dice_roll.die_2,
        )
        review = _computer_review(game, chosen_turn)
        try:
            after = _apply_turn_and_advance(game, chosen_turn)
        except MoveValidationError:
            game.board_state = board_before.copy()
            legal_turn_moves = game.board_state.generate_legal_turn_moves(
                player=game.current_turn,
                dice_roll=game.current_dice_roll,
                deduplicate_final_states=False,
            )
            fallback_turn = (
                _choose_computer_turn(game=game, legal_turn_moves=legal_turn_moves)
                if legal_turn_moves
                else TurnMove(
                    player=game.current_turn,
                    dice_roll=game.current_dice_roll,
                    moves=[],
                )
            )
            review = _computer_review(game, fallback_turn)
            after = _apply_turn_and_advance(game, fallback_turn)
            chosen_turn = fallback_turn
        _record_turn_history_entry(
            game=game,
            player=chosen_turn.player,
            dice_roll=dice_roll_before,
            move_played=chosen_turn,
            board_before=board_before,
            board_after=after,
            analysis_result=review,
            match_context=context,
        )
        game.pending_computer_turn = None
        game.computer_turn_phase = ComputerTurnPhase.MOVED
        game.computer_turn_ready_at = now + COMPUTER_MOVED_DISPLAY_SECONDS
        return

    if phase == ComputerTurnPhase.MOVED:
        game.computer_turn_phase = ComputerTurnPhase.IDLE
        game.computer_turn_ready_at = None


def _choose_computer_turn(
    game: GameState,
    legal_turn_moves: list[TurnMove],
) -> TurnMove:
    if len(legal_turn_moves) == 1 or game.current_dice_roll is None:
        return legal_turn_moves[0]

    win_only = _single_win_decides_match(game)
    ranked = COMPUTER_RANKING_ENGINE.rank_moves(
        board_state_before_move=game.board_state,
        dice_roll=game.current_dice_roll,
        player_color=game.current_turn,
        deduplicate_final_states=True,
        win_only=win_only,
    )
    if win_only:
        ranked = _apply_match_context_to_analysis(ranked, game, game.current_turn)

    weights = _COMPUTER_MOVE_WEIGHTS[game.computer_difficulty or ComputerDifficulty.BEGINNER]
    shortlist: list[TurnMove] = []
    for candidate in ranked.candidates:
        if candidate.move in legal_turn_moves:
            shortlist.append(candidate.move)
            if len(shortlist) == len(weights):
                break

    if not shortlist:
        # Both native and heuristic rankings failed to match a legal play.
        return legal_turn_moves[0]
    if len(shortlist) == 1:
        return shortlist[0]
    return choices(shortlist, weights=weights[:len(shortlist)], k=1)[0]


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/dice/commit")
def commit_dice() -> dict[str, str]:
    return {"commitment": fair_dice.commit()}


def _claim_dice(request: fair_dice.DiceRequest | None) -> fair_dice.DiceSequence | None:
    if request is None:
        return None
    sequence = fair_dice.consume(request)
    if sequence is None:
        raise HTTPException(409, "Dice setup expired or was already used. Please start again.")
    return sequence


def _rooms_for(user_id: str) -> list[rooms.Room]:
    """List live and saved rooms under _restore_lock. Private rematches stay on results."""
    pending = []
    now = monotonic()
    for lobby in list(ONLINE_LOBBIES.values()):
        if lobby.invite_deadline is None:
            continue
        if lobby.invite_deadline <= now:
            del ONLINE_LOBBIES[lobby.lobby_code]
        elif (lobby.host and lobby.invited_user_id
              and user_id in (lobby.host.id, lobby.invited_user_id)):
            pending.append(rooms.Room(
                lobby_code=lobby.lobby_code, white=lobby.host.id, black=lobby.invited_user_id,
                match_length=lobby.match_length, live_invite=True,
            ))
    return pending + rooms.list_rooms(SNAPSHOTS, user_id)


@app.get("/social")
def social(user: CurrentUser) -> dict:
    """Pending invitations and account-bound rooms, newest activity first."""
    contacts = accounts.get_friends(user)
    friends = {friend.id: friend for friend in contacts.friends}
    with _restore_lock:
        invites, sent, active, recent = [], [], [], []
        for room in _rooms_for(user.id):
            if room.action == "invite":
                if room.black == user.id and room.white in friends:
                    invites.append({"lobby_code": room.lobby_code, "host": friends[room.white],
                                    "match_length": room.match_length,
                                    **({} if room.live_invite else {"by_turn": True})})
                elif room.white == user.id and room.black in friends:
                    sent.append({"lobby_code": room.lobby_code, "friend": friends[room.black],
                                 "match_length": room.match_length, "by_turn": not room.live_invite})
            elif room.action == "finished":
                if len(recent) < 5:
                    recent.append(room.for_player(user.id))
            else:
                active.append(room.for_player(user.id))
    return {
        "user": user, **contacts.model_dump(), "invites": invites,
        "sent": sent, "matches": active, "recent": recent,
        "opponents": ratings.get_opponents(user),
    }


def _invite_friend(lobby: OnlineLobby, *, by_turn: bool) -> None:
    assert lobby.host and lobby.invited_user_id
    for existing in _rooms_for(lobby.host.id):
        if existing.action == "invite" and lobby.invited_user_id in (existing.black, existing.white):
            raise HTTPException(409, "There’s already a pending invite. Check Friends.")
    if not by_turn:
        lobby.invite_deadline = monotonic() + 300
        return
    lobby.async_until = time() + SnapshotStore.RETENTION_SECONDS
    room = rooms.Room(lobby_code=lobby.lobby_code, white=lobby.host.id,
                      black=lobby.invited_user_id, match_length=lobby.match_length)
    rooms.store(SNAPSHOTS).save({f"lobby:{lobby.lobby_code}": _lobby_json.dump_json(lobby)},
                                room=room.row())


@app.post("/lobbies", response_model=CreateLobbyResponse, status_code=201)
def create_lobby(user: OptionalUser, request: CreateLobbyRequest | None = None) -> CreateLobbyResponse:
    request = request or CreateLobbyRequest()
    if request.match_length not in (1, 3, 5, 7, 9):
        raise HTTPException(status_code=400, detail="match_length must be one of 1,3,5,7,9.")
    if request.by_turn and not request.friend_id:
        raise HTTPException(400, "Select a friend to play by turns.")
    if request.friend_id:
        if not user:
            raise HTTPException(401, "Sign in to challenge a friend.")
        if not accounts.are_friends(user.id, request.friend_id):
            raise HTTPException(403, "You can only challenge an accepted friend.")
    with _restore_lock:
        lobby_code = _generate_lobby_code()
        host_player_id = str(uuid4())
        lobby = OnlineLobby(
            lobby_code=lobby_code,
            host_player_id=host_player_id,
            match_length=request.match_length,
            dice_sequence=_claim_dice(request.dice),
            host=user,
            invited_user_id=request.friend_id,
        )
        if request.friend_id:
            _invite_friend(lobby, by_turn=request.by_turn)
        elif SNAPSHOTS is not None:
            SNAPSHOTS.save({f"lobby:{lobby_code}": _lobby_json.dump_json(lobby)})
        ONLINE_LOBBIES[lobby_code] = lobby
    return CreateLobbyResponse(
        lobby_code=lobby_code,
        player_id=host_player_id,
        player_color=PlayerColor.WHITE,
        game_id=None,
        status="WAITING_FOR_OPPONENT",
    )


@app.delete("/lobbies/{lobby_code}/invite")
def cancel_invite(lobby_code: str, user: CurrentUser) -> dict:
    with _restore_lock:
        lobby = _find_lobby(lobby_code)
        if not lobby or not lobby.invited_user_id or not lobby.host:
            raise HTTPException(404, "This challenge is no longer available.")
        if user.id not in (lobby.host.id, lobby.invited_user_id):
            raise HTTPException(403, "This challenge is for another player.")
        if lobby.game_id:
            raise HTTPException(409, "This match has already started.")
        if lobby.async_until is not None:
            rooms.store(SNAPSHOTS).remove_invite(lobby.lobby_code)
        del ONLINE_LOBBIES[lobby.lobby_code]
    return {"ok": True}


@app.get("/lobbies/{lobby_code}", response_model=LobbyStatusResponse)
def get_lobby_status(lobby_code: str, user: OptionalUser) -> LobbyStatusResponse:
    lobby = _find_lobby(lobby_code)
    if lobby is None:
        raise HTTPException(status_code=404, detail="Lobby not found.")
    if lobby.rematch_from and not lobby.invited_user_id and not lobby.game_id:
        raise HTTPException(403, "Open the rematch on the results screen.")
    if lobby.invited_user_id and (not user or not lobby.host or user.id not in (lobby.host.id, lobby.invited_user_id)):
        raise HTTPException(403, "This challenge is for another player.")

    game_ready = lobby.game_id is not None
    seed = lobby.dice_sequence
    return LobbyStatusResponse(
        dice=fair_dice.DiceRequest(
            commitment=seed.proof([], finished=False).commitment, client_seed=seed.client_seed
        ) if seed else None,
        lobby_code=lobby.lobby_code,
        game_id=lobby.game_id,
        host_joined=True,
        guest_joined=lobby.guest_player_id is not None,
        status="GAME_READY" if game_ready else "WAITING_FOR_OPPONENT",
    )


@app.post("/lobbies/{lobby_code}/join", response_model=JoinLobbyResponse)
def join_lobby(
    lobby_code: str, user: OptionalUser, request: JoinLobbyRequest | None = None
) -> JoinLobbyResponse:
    # The last available seat and cancellation must be mutually exclusive.
    with _restore_lock:
        return _join_lobby(lobby_code, user, request or JoinLobbyRequest())


def _join_lobby(
    lobby_code: str, user: accounts.User | None, request: JoinLobbyRequest
) -> JoinLobbyResponse:
    lobby = _find_lobby(lobby_code)
    if lobby is None:
        raise HTTPException(status_code=404, detail="Lobby not found.")

    existing_player_id = request.player_id
    if not existing_player_id and user and lobby.game_id:
        # Resume without a browser seat only for the authenticated owner.
        game = _get_game_or_404(lobby.game_id)
        session = ONLINE_GAME_SESSIONS.get(game.game_id)
        if session:
            for color, account in session.players.items():
                if account.id == user.id:
                    existing_player_id = (session.white_player_id if color == PlayerColor.WHITE
                                          else session.black_player_id)
                    break

    if existing_player_id and existing_player_id in (lobby.host_player_id, lobby.guest_player_id):
        if lobby.game_id is None:
            raise HTTPException(
                status_code=400,
                detail="Lobby is waiting for opponent. Share the code with a second player.",
            )
        game = _get_game_or_404(lobby.game_id)
        return JoinLobbyResponse(
            lobby_code=lobby.lobby_code,
            game_id=lobby.game_id,
            player_id=existing_player_id,
            player_color=_require_online_player(game, existing_player_id, user),
            account_bound=len(ONLINE_GAME_SESSIONS[game.game_id].players) == 2,
            status="JOINED",
        )

    if lobby.guest_player_id is None:
        if lobby.rematch_from and not lobby.invited_user_id:
            raise HTTPException(403, "Only your previous opponent can accept this rematch.")
        if lobby.host and user and lobby.host.id == user.id:
            raise HTTPException(409, "You cannot play against your own account.")
        if lobby.invited_user_id:
            if not user or user.id != lobby.invited_user_id:
                raise HTTPException(403, "Only the invited friend can join this match.")
            if not lobby.host or not accounts.are_friends(lobby.host.id, user.id):
                raise HTTPException(403, "You are no longer friends with this player.")
        if lobby.dice_sequence and not request.guest_seed:
            raise HTTPException(409, "Refresh your game to join this lobby with verified dice.")
        lobby.guest_player_id = str(uuid4())
        session = _create_online_game_from_lobby(lobby, request.guest_seed, user)
        return JoinLobbyResponse(
            lobby_code=lobby.lobby_code,
            game_id=session.game_id,
            player_id=lobby.guest_player_id,
            player_color=PlayerColor.BLACK,
            account_bound=len(session.players) == 2,
            status="JOINED",
        )

    raise HTTPException(status_code=409, detail="Lobby already has two players.")


class RematchAction(BaseModel):
    action: Literal["offer", "accept", "cancel"]
    lobby_code: str | None = None
    dice: fair_dice.DiceRequest | None = None
    guest_seed: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")


def _rematch(
    game_id: str, player_id: str, user: accounts.User | None, request: RematchAction | None = None
) -> dict:
    """Both seats have to opt in from the original match. No shared guest code."""
    game = _get_game_or_404(game_id)
    color = _require_online_player(game, player_id, user)
    if not game.winner:
        raise HTTPException(409, "Finish this match before starting a rematch.")
    session = ONLINE_GAME_SESSIONS[game_id]
    lobby = _find_lobby(session.rematch_code) if session.rematch_code else None
    if lobby and lobby.rematch_from != game_id:
        lobby = None
    if request and request.action == "offer":
        if lobby:
            raise HTTPException(409, "A rematch already exists. Check the offer.")
        if not request.dice:
            raise HTTPException(400, "Prepare fresh dice for the rematch.")
        host = session.players.get(color)
        opponent = session.players.get(BoardState.opponent(color))
        lobby = OnlineLobby(
            lobby_code=_generate_lobby_code(), host_player_id=str(uuid4()),
            match_length=game.match_length, host=host, dice_sequence=_claim_dice(request.dice),
            rematch_from=game_id, rematch_by=color,
        )
        if host and opponent and accounts.are_friends(host.id, opponent.id):
            lobby.invited_user_id = opponent.id
            _invite_friend(lobby, by_turn=True)
        else:
            lobby.invite_deadline = monotonic() + 300
        ONLINE_LOBBIES[lobby.lobby_code] = lobby
        session.rematch_code = lobby.lobby_code
        _save_game(game)
    elif request:
        if not lobby or request.lobby_code != lobby.lobby_code or lobby.game_id:
            raise HTTPException(409, "This rematch offer has changed.")
        if request.action == "cancel":
            if lobby.async_until:
                rooms.store(SNAPSHOTS).remove_invite(lobby.lobby_code)
            del ONLINE_LOBBIES[lobby.lobby_code]
            return {"status": "available"}
        if color == lobby.rematch_by:
            raise HTTPException(403, "Only your opponent may accept this rematch.")
        if not request.guest_seed:
            raise HTTPException(400, "Prepare a new dice contribution.")
        if lobby.invited_user_id:
            _join_lobby(lobby.lobby_code, user, JoinLobbyRequest(guest_seed=request.guest_seed))
        else:
            lobby.guest_player_id = str(uuid4())
            _create_online_game_from_lobby(lobby, request.guest_seed, session.players.get(color))
    if not lobby:
        return {"status": "available"}
    host_seat = color == lobby.rematch_by
    if lobby.game_id:
        return {"status": "ready", "lobby_code": lobby.lobby_code, "game_id": lobby.game_id,
                "player_color": "WHITE" if host_seat else "BLACK",
                "player_id": lobby.host_player_id if host_seat else lobby.guest_player_id}
    return {"status": "waiting" if host_seat else "invited", "lobby_code": lobby.lobby_code,
            "by_turn": bool(lobby.async_until), "dice": lobby.dice_sequence.proof([], finished=False)}


@app.get("/games/{game_id}/rematch")
def rematch_status(game_id: str, player_id: str, user: OptionalUser) -> dict:
    with _restore_lock:
        return _rematch(game_id, player_id, user)


@app.post("/games/{game_id}/rematch")
def rematch(game_id: str, player_id: str, user: OptionalUser, request: RematchAction) -> dict:
    with _restore_lock:
        return _rematch(game_id, player_id, user, request)


@app.post("/games", response_model=GameStateResponse, status_code=201)
def create_game(request: CreateGameRequest) -> GameStateResponse:
    if request.mode != GameMode.VS_COMPUTER and request.computer_difficulty is not None:
        raise HTTPException(
            status_code=400,
            detail="computer_difficulty can only be provided for VS_COMPUTER mode.",
        )

    if request.match_length not in (1, 3, 5, 7, 9):
        raise HTTPException(status_code=400, detail="match_length must be one of 1,3,5,7,9.")

    game_id = str(uuid4())
    game = GameState.new_game(
        game_id=game_id,
        mode=request.mode,
        computer_difficulty=request.computer_difficulty,
        match_length=request.match_length,
    )
    game.dice_sequence = _claim_dice(request.dice)
    _initialize_opening_roll(game)
    IN_MEMORY_GAMES[game_id] = game
    GAME_MOVE_HISTORY[game_id] = []
    _save_game(game)
    return _serialize_game_state(game)


def _resolve_cube(game: GameState, action: str) -> None:
    offerer = game.cube_offered_by
    assert offerer is not None
    game.record_cube_decision("take" if action == "accept" else "pass")
    if action == "accept":
        game.cube_value *= 2
        game.cube_owner = BoardState.opponent(offerer)
        game.cube_offered_by = None
        return

    # Passing concedes this game at the old stake. No turn or dice are consumed.
    _award_game(game, offerer, game.cube_value)


@app.post("/games/{game_id}/cube/offer", response_model=GameStateResponse)
async def offer_double(
    game_id: str, request: CubeActionRequest, user: OptionalUser, player_id: str | None = None
) -> GameStateResponse:
    game = _get_game_or_404(game_id)
    if game.mode == GameMode.ONLINE_MULTIPLAYER:
        _require_online_player(game, player_id, user, require_current_turn=True)
    if game.mode == GameMode.VS_COMPUTER and request.player == COMPUTER_PLAYER:
        raise HTTPException(status_code=403, detail="The computer controls its own cube.")
    reason = game.cube_block_reason(request.player)
    if reason:
        raise HTTPException(status_code=400, detail=reason)

    if game.mode == GameMode.VS_COMPUTER:
        # Evaluate a private offer. Never leave a pending computer response on
        # disk, and never apply a stale response if another client has played.
        offer = replace(game, cube_offered_by=request.player, board_state=game.board_state.copy())
        action = await run_in_threadpool(decide_cube, offer)
        if game.turn_number != offer.turn_number or game.cube_block_reason(request.player):
            raise HTTPException(status_code=409, detail="The turn changed during this double.")
        game.cube_offered_by = request.player
        _resolve_cube(game, action)
    else:
        game.cube_offered_by = request.player

    _save_game(game)
    response = _serialize_game_state(game)
    await BROADCASTS.broadcast_game_state(game)
    return response


@app.post("/games/{game_id}/cube/respond", response_model=GameStateResponse)
async def respond_double(
    game_id: str, request: CubeActionRequest, user: OptionalUser, player_id: str | None = None
) -> GameStateResponse:
    game = _get_game_or_404(game_id)
    if game.mode == GameMode.VS_COMPUTER and request.player == COMPUTER_PLAYER:
        raise HTTPException(status_code=403, detail="The computer controls its own cube.")
    if game.cube_offered_by is None:
        raise HTTPException(status_code=400, detail="No pending cube offer.")
    if request.action not in ("accept", "reject"):
        raise HTTPException(status_code=400, detail="action must be 'accept' or 'reject'.")
    offering_player = game.cube_offered_by
    responding_player = BoardState.opponent(offering_player)
    if game.mode == GameMode.ONLINE_MULTIPLAYER and _require_online_player(game, player_id, user) != responding_player:
        raise HTTPException(status_code=403, detail="Only the opponent may respond.")
    if request.player != responding_player:
        raise HTTPException(status_code=400, detail="Only opponent may respond to cube offer.")

    _resolve_cube(game, request.action)
    _save_game(game)
    response = _serialize_game_state(game)
    await BROADCASTS.broadcast_game_state(game)
    return response


def _computer_accepts_resignation(game: GameState, offer: Resignation) -> bool:
    # A guaranteed match win or the full loss visible on the board is enough.
    need = game.match_length - _score_for(game, COMPUTER_PLAYER)
    if offer.points >= min(need, _calculate_game_points(game.board_state, COMPUTER_PLAYER, game.cube_value)):
        return True

    # Otherwise compare the guaranteed points with playing on, accounting for
    # any exposed dice. Gammons include backgammons in the engine estimates.
    engine = COMPUTER_RANKING_ENGINE
    best = None
    if offer.dice_roll:
        best = engine.rank_moves(game.board_state, offer.dice_roll, offer.player).best_move
    ev = best.evaluation if best else engine.evaluate_position(game.board_state, offer.player)
    cube = game.cube_value
    single, gammon, backgammon = (min(need, n * cube) for n in (1, 2, 3))
    expected = (
        ev.lose_probability * single
        + ev.gammon_lose_probability * (gammon - single)
        + ev.backgammon_lose_probability * (backgammon - gammon)
        - ev.win_probability * min(cube, game.match_length - _score_for(game, offer.player))
    )
    return offer.points >= expected


def _accept_resignation(game: GameState, offer: Resignation) -> None:
    game.resignations.append(offer)
    _award_game(game, BoardState.opponent(offer.player), offer.points)


@app.post("/games/{game_id}/resign/offer", response_model=GameStateResponse)
async def offer_resignation(
    game_id: str, request: ResignRequest, user: OptionalUser, player_id: str | None = None
) -> GameStateResponse:
    game = _get_game_or_404(game_id)
    if game.mode == GameMode.ONLINE_MULTIPLAYER:
        if _require_online_player(game, player_id, user, require_current_turn=True) != request.player:
            raise HTTPException(status_code=403, detail="You can only resign your own game.")
    if game.mode == GameMode.VS_COMPUTER and request.player == COMPUTER_PLAYER:
        raise HTTPException(status_code=403, detail="You cannot resign for the computer.")
    if game.winner or game.cube_offered_by or game.resignation_offer:
        raise HTTPException(status_code=400, detail="Cannot resign after the match or during an offer.")
    if request.game_number != len(game.opening_turns) or request.turn_index != len(game.turn_history):
        raise HTTPException(status_code=409, detail="The turn changed. Check the current score.")
    if request.player != game.current_turn:
        raise HTTPException(status_code=400, detail="You can only resign on your turn.")
    opponent = BoardState.opponent(request.player)
    if request.multiplier == 2:
        if game.board_state.borne_off_counts[request.player]:
            raise HTTPException(status_code=400, detail="You already bore off a checker. Offer a single.")
        if _score_for(game, opponent) + game.cube_value >= game.match_length:
            raise HTTPException(status_code=400, detail="A single already decides the match.")

    offer = Resignation(
        **request.model_dump(), points=game.cube_value * request.multiplier,
        dice_roll=game.current_dice_roll,
    )
    if game.mode == GameMode.VS_COMPUTER:
        position = replace(game, board_state=game.board_state.copy())
        accepted = await run_in_threadpool(_computer_accepts_resignation, position, offer)
        if (game.winner or game.cube_offered_by or game.current_dice_roll is not offer.dice_roll
                or game.cube_value != position.cube_value or request.game_number != len(game.opening_turns)
                or request.turn_index != len(game.turn_history)):
            raise HTTPException(status_code=409, detail="The position changed during the offer.")
        if not accepted:
            reason = "Try offering a gammon or play on." if offer.multiplier == 1 else "A backgammon is still possible. Play on."
            raise HTTPException(status_code=400, detail=f"The computer declined. {reason}")
        _accept_resignation(game, offer)
    else:
        game.resignation_offer = offer
    _save_game(game)
    response = _serialize_game_state(game)
    await BROADCASTS.broadcast_game_state(game)
    return response


@app.post("/games/{game_id}/resign/respond", response_model=GameStateResponse)
async def respond_resignation(
    game_id: str, request: ResignResponseRequest, user: OptionalUser, player_id: str | None = None
) -> GameStateResponse:
    game = _get_game_or_404(game_id)
    offer = game.resignation_offer
    if not offer:
        raise HTTPException(status_code=400, detail="No pending resignation.")
    opponent = BoardState.opponent(offer.player)
    if game.mode == GameMode.ONLINE_MULTIPLAYER and _require_online_player(game, player_id, user) != opponent:
        raise HTTPException(status_code=403, detail="Only the opponent may respond.")
    if request.player != opponent:
        raise HTTPException(status_code=400, detail="Only the opponent may respond.")
    if (request.game_number != offer.game_number or request.turn_index != offer.turn_index
            or request.multiplier != offer.multiplier):
        raise HTTPException(status_code=409, detail="This resignation offer has changed.")
    if request.accept:
        _accept_resignation(game, offer)
    elif game.mode == GameMode.VS_COMPUTER:
        game.declined_computer_multiplier = offer.multiplier
    game.resignation_offer = None
    _save_game(game)
    response = _serialize_game_state(game)
    await BROADCASTS.broadcast_game_state(game)
    return response


@app.get("/games/{game_id}", response_model=GameStateResponse)
def get_game(game_id: str) -> GameStateResponse:
    game = _get_game_or_404(game_id)
    _progress_computer_turn(game)
    return _serialize_game_state(game)


@app.post("/games/{game_id}/roll", response_model=RollDiceResponse)
async def roll_dice(game_id: str, user: OptionalUser, player_id: str | None = None) -> RollDiceResponse:
    game = _get_game_or_404(game_id)

    if game.winner is not None:
        raise HTTPException(
            status_code=400,
            detail=f"Game is over. Winner is {game.winner.value}.",
        )

    if game.mode == GameMode.VS_COMPUTER and game.current_turn == COMPUTER_PLAYER:
        raise HTTPException(
            status_code=400,
            detail="Computer rolls automatically during its turn.",
        )
    if game.mode == GameMode.ONLINE_MULTIPLAYER:
        _require_online_player(game, player_id, user, require_current_turn=True)
    if game.current_dice_roll is not None:
        raise HTTPException(
            status_code=400,
            detail="Dice have already been rolled for the current turn.",
        )
    if game.cube_offered_by is not None:
        raise HTTPException(status_code=400, detail="Resolve pending cube offer first.")
    if game.resignation_offer:
        raise HTTPException(status_code=400, detail="Resolve the resignation offer first.")

    game.current_dice_roll = _roll_for_turn(game)
    _save_game(game)
    response = RollDiceResponse(
        game_id=game.game_id,
        player=game.current_turn,
        dice_roll=DiceRollModel(
            die_1=game.current_dice_roll.die_1, die_2=game.current_dice_roll.die_2
        ),
    )
    await BROADCASTS.broadcast_game_state(game)
    return response


@app.post("/games/{game_id}/move", response_model=GameStateResponse)
async def apply_turn_move(
    game_id: str, turn_move: TurnMoveModel, user: OptionalUser, player_id: str | None = None
) -> GameStateResponse:
    game = _get_game_or_404(game_id)

    if game.winner is not None:
        raise HTTPException(
            status_code=400,
            detail=f"Game is over. Winner is {game.winner.value}.",
        )

    if game.current_dice_roll is None:
        raise HTTPException(
            status_code=400,
            detail="Cannot apply move before rolling dice for the current turn.",
        )
    if game.cube_offered_by is not None:
        raise HTTPException(status_code=400, detail="Resolve pending cube offer first.")
    if game.resignation_offer:
        raise HTTPException(status_code=400, detail="Resolve the resignation offer first.")

    if game.mode == GameMode.VS_COMPUTER and game.current_turn == COMPUTER_PLAYER:
        raise HTTPException(
            status_code=400,
            detail="It is currently the computer's turn.",
        )
    if game.mode == GameMode.ONLINE_MULTIPLAYER:
        player_color = _require_online_player(
            game, player_id, user, require_current_turn=True
        )
        if turn_move.player != player_color:
            raise HTTPException(
                status_code=400,
                detail=f"Turn move player does not match authenticated player ({player_color.value}).",
            )

    if turn_move.player != game.current_turn:
        raise HTTPException(
            status_code=400,
            detail=(
                "Turn move player does not match current turn. "
                f"Expected {game.current_turn.value}."
            ),
        )

    if not _dice_rolls_match(turn_move.dice_roll, game.current_dice_roll):
        raise HTTPException(
            status_code=400,
            detail=(
                "Submitted dice roll does not match current turn roll. "
                f"Expected ({game.current_dice_roll.die_1}, {game.current_dice_roll.die_2})."
            ),
        )

    board_state_before_move = game.board_state.copy()
    dice_roll_before_move = DiceRoll(
        die_1=game.current_dice_roll.die_1,
        die_2=game.current_dice_roll.die_2,
    )

    all_legal_turn_move_orders = game.board_state.generate_legal_turn_moves(
        player=game.current_turn,
        dice_roll=game.current_dice_roll,
        deduplicate_final_states=False,
    )
    if not all_legal_turn_move_orders:
        all_legal_turn_move_orders = [
            TurnMove(player=turn_move.player, dice_roll=dice_roll_before_move, moves=[])
        ]

    try:
        requested_moves = [
            SingleCheckerMove(
                player=turn_move.player,
                from_point=move.from_point,
                to_point=move.to_point,
                from_bar=move.from_bar,
                to_borne_off=move.to_borne_off,
            )
            for move in turn_move.moves
        ]
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid move payload: {exc}") from exc

    requested_turn = TurnMove(
        player=turn_move.player,
        dice_roll=dice_roll_before_move,
        moves=requested_moves,
    )

    is_legal = any(
        legal_turn.moves == requested_turn.moves
        for legal_turn in all_legal_turn_move_orders
    )
    if not is_legal:
        legal_turn_moves_for_display = game.board_state.generate_legal_turn_moves(
            player=game.current_turn, dice_roll=game.current_dice_roll
        )
        raise HTTPException(
            status_code=400,
            detail={
                "message": "Submitted turn move is not legal for the current board and dice.",
                "legal_moves": [
                    _serialize_turn_move(legal_turn).model_dump()
                    for legal_turn in legal_turn_moves_for_display
                ],
            },
        )

    # A deep search must not hold the event loop for every other match.
    # Keep the actual roll object as a token so two submissions that race
    # cannot both advance the same turn after waiting for the engine.
    active_roll = game.current_dice_roll
    post_move_analysis = await run_in_threadpool(
        _build_post_move_analysis,
        board_state_before_move=board_state_before_move,
        dice_roll=dice_roll_before_move,
        player=turn_move.player,
        your_move=requested_turn,
        game=game,
    )

    if game.current_dice_roll is not active_roll or game.resignation_offer:
        raise HTTPException(status_code=409, detail="This turn was already played.")
    context = _turn_context(game)
    try:
        after = _apply_turn_and_advance(game, requested_turn)
    except MoveValidationError as exc:
        raise HTTPException(status_code=400, detail=f"Move validation failed: {exc}") from exc

    _record_turn_history_entry(
        game=game,
        player=requested_turn.player,
        dice_roll=dice_roll_before_move,
        move_played=requested_turn,
        board_before=board_state_before_move,
        board_after=after,
        analysis_result=post_move_analysis,
        match_context=context,
    )

    _save_game(game)
    response = _serialize_game_state(game, post_move_analysis=post_move_analysis)
    await BROADCASTS.broadcast_game_state(game, post_move_analysis=post_move_analysis)
    return response


@app.post("/games/{game_id}/computer/step", response_model=GameStateResponse)
async def step_computer_turn(game_id: str) -> GameStateResponse:
    game = _get_game_or_404(game_id)
    if game.mode != GameMode.VS_COMPUTER:
        raise HTTPException(
            status_code=400,
            detail="Computer stepping is available only in VS_COMPUTER mode.",
        )

    # Self-heal stalled computer turns by allowing multiple state transitions
    # in one step call when timing gates have already elapsed.
    for _ in range(4):
        before = (
            game.current_turn,
            game.computer_turn_phase,
            game.current_dice_roll.die_1 if game.current_dice_roll else None,
            game.current_dice_roll.die_2 if game.current_dice_roll else None,
            game.turn_number,
        )
        await run_in_threadpool(_progress_computer_turn, game)
        after = (
            game.current_turn,
            game.computer_turn_phase,
            game.current_dice_roll.die_1 if game.current_dice_roll else None,
            game.current_dice_roll.die_2 if game.current_dice_roll else None,
            game.turn_number,
        )
        if after == before:
            break
        if game.current_turn != COMPUTER_PLAYER:
            break
    response = _serialize_game_state(game)
    await BROADCASTS.broadcast_game_state(game)
    return response


def _reviewable(game: GameState, turn: TurnHistoryEntry) -> bool:
    # Old one-point records have an unambiguous score even without context.
    grade = turn.analysis_result
    return (
        bool(turn.move_played.moves)
        and (game.match_length == 1 or turn.match_context is not None)
        and (not grade or grade.choice_count != 1)
    )


def _rollout_payload(turn: TurnHistoryEntry) -> dict:
    # Only send position data to the worker. Never give it a live game,
    # participants, dice seeds or knowledge of the actual subsequent rolls.
    grade = turn.analysis_result
    return {
        "board": _serialize_board_state(turn.board_before).model_dump(mode="json"),
        "player": turn.player.value,
        "dice": [turn.dice_roll.die_1, turn.dice_roll.die_2],
        "played": [[m.from_point, m.to_point] for m in turn.move_played.moves],
        "hint": [[m.from_point, m.to_point] for m in grade.best_move.moves] if grade else None,
        "context": list(turn.match_context or (1, 1, 1)),
    }


def _automatic_rollouts(game: GameState, history: list[TurnHistoryEntry]) -> dict[int, dict]:
    """Give close alternatives a place alongside the most expensive errors."""
    if not game.winner or len(history) != len(game.turn_history):
        return {}
    errors, close = [], []
    for i, entry in enumerate(history):
        if game.mode == GameMode.VS_COMPUTER and entry.player == COMPUTER_PLAYER:
            continue
        grade = entry.analysis_result
        if grade is None or not _reviewable(game, entry):
            continue
        if grade.classification != MoveQualityClass.GOOD:
            errors.append((grade.equity_loss, i))
        else:
            # Prefer a different final position over an equivalent move order.
            close.append((grade.equity_loss, i))
    errors.sort(reverse=True)
    close.sort(reverse=True)
    selected = errors[:3] + close[:2]
    selected += (errors[3:] + close[2:])[:5 - len(selected)]
    return {i: _rollout_payload(history[i]) for _, i in selected}


def _finished_rollouts(game_id: str) -> tuple[GameState, list[TurnHistoryEntry], RolloutJobs]:
    game = _get_game_or_404(game_id)
    history = GAME_MOVE_HISTORY.get(game_id, [])
    if not game.winner or len(history) != len(game.turn_history):
        raise HTTPException(409, "Rollouts are available after the match.")
    if app.state.rollouts is None:
        raise HTTPException(503, "Rollout analysis is unavailable on this server.")
    return game, history, app.state.rollouts


@app.get("/games/{game_id}/rollouts")
def rollout_status(game_id: str) -> dict:
    _, _, jobs = _finished_rollouts(game_id)
    return jobs.status(game_id)


@app.post("/games/{game_id}/rollouts/{index}", status_code=202)
def request_rollout(game_id: str, index: int) -> dict:
    game, history, jobs = _finished_rollouts(game_id)
    if not 0 <= index < len(history):
        raise HTTPException(404, "That turn is unavailable.")
    if not _reviewable(game, history[index]):
        raise HTTPException(409, "This turn has no choice or is missing its original match score.")
    try:
        jobs.enqueue(game_id, {index: _rollout_payload(history[index])}, full=True)
    except RolloutQueueFull as exc:
        raise HTTPException(429, "The analysis queue is full. Please try again later.") from exc
    return jobs.status(game_id)


@app.get("/games/{game_id}/computer-review", response_model=dict[int, PostMoveAnalysisResponse])
@lru_cache(maxsize=32)
def missing_computer_reviews(game_id: str) -> dict[int, PostMoveAnalysisResponse]:
    """Recover ungraded computer plays in completed matches saved before PR."""
    game = _get_game_or_404(game_id)
    history = GAME_MOVE_HISTORY.get(game_id, [])
    if game.mode != GameMode.VS_COMPUTER or not game.winner or len(history) != len(game.turn_history):
        raise HTTPException(409, "A completed match against the computer is required.")
    reviews = {}
    for index, entry in enumerate(history):
        if entry.player != COMPUTER_PLAYER or entry.analysis_result is not None:
            continue
        # In a one-point match, ordinary wins always decide the match.
        # In longer matches, never grade old plays using the final score.
        if entry.match_context is None and game.match_length > 1:
            continue
        black_need, white_need, cube = entry.match_context or (1, 1, 1)
        before = replace(
            game, board_state=entry.board_before, current_turn=entry.player,
            current_dice_roll=entry.dice_roll, winner=None, cube_value=cube,
            score_black=game.match_length - black_need, score_white=game.match_length - white_need,
        )
        reviews[index] = _grade_play(before, entry.move_played)
    return reviews


@lru_cache(maxsize=128)
def _finished_luck(game_id: str) -> MatchLuck:
    game = _get_game_or_404(game_id)
    history = GAME_MOVE_HISTORY.get(game_id, [])
    if not game.winner or not history or len(history) != len(game.turn_history):
        raise HTTPException(409, "The completed match history is not available yet.")
    try:
        return summarize(history, game.opening_turns, len(game.resignations))
    except (subprocess.SubprocessError, OSError, ValueError) as exc:
        raise HTTPException(503, "Could not estimate dice luck. Please retry.") from exc


@app.get("/games/{game_id}/cube-review")
def cube_review(game_id: str, offset: int = 0) -> CubeReview:
    game = _get_game_or_404(game_id)
    if not game.winner:
        raise HTTPException(409, "Cube analysis is available after the match.")
    if not 0 <= offset <= len(game.cube_history):
        raise HTTPException(400, "Invalid cube review offset.")
    return review_page(game, offset)


@app.get("/games/{game_id}/match-luck")
def match_luck(game_id: str) -> MatchLuck:
    # Score only finished, immutable histories. Keep the normal moves, socket
    # updates and results screen independent of this potentially slow work.
    return _finished_luck(game_id)


@app.get("/games/{game_id}/luck/{index}")
def turn_luck(game_id: str, index: int) -> LuckAnalysis:
    game = _get_game_or_404(game_id)
    history = GAME_MOVE_HISTORY.get(game_id, [])
    if not 0 <= index < len(history):
        raise HTTPException(404, "That turn has not been played.")
    turn = history[index]
    return analyze_luck(
        turn.board_before, turn.player, turn.dice_roll, turn.move_played,
        opening=index in game.opening_turns,
    )


def _practice_turn(request: PracticeRequest, *, partial: bool) -> tuple[GameState, list[TurnMove], TurnMove]:
    """Create a throwaway position. Never look up or modify a live game."""
    state, player = request.board_state, request.player
    if len(state.points) != 24:
        raise HTTPException(422, "A board needs exactly 24 points.")
    if not all(0 <= n < request.match_length for n in (request.score.WHITE, request.score.BLACK)):
        raise HTTPException(422, "The match score must be below the target.")
    try:
        board = BoardState(
            points=[Point(p.owner, p.checker_count) for p in state.points],
            bar_counts=state.bar_counts,
            borne_off_counts=state.borne_off_counts,
        )
        for color in PlayerColor:
            count = sum(p.checker_count for p in board.points if p.owner == color)
            if count + board.bar_counts[color] + board.borne_off_counts[color] != 15:
                raise ValueError("Each side must have 15 checkers, including bar and tray.")
            if board.borne_off_counts[color] == 15:
                raise ValueError("The game is already over.")
        dice = DiceRoll(request.dice_roll.die_1, request.dice_roll.die_2)
        steps = [SingleCheckerMove(player, **m.model_dump()) for m in request.moves or []]
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    game = GameState(
        "practice", GameMode.LOCAL, board, player, current_dice_roll=dice,
        match_length=request.match_length, cube_value=request.cube_value,
        score_white=request.score.WHITE, score_black=request.score.BLACK,
    )
    turns = board.generate_legal_turn_moves(player, dice, deduplicate_final_states=False)
    if request.moves is not None and not any(
        steps == (turn.moves[:len(steps)] if partial else turn.moves) for turn in turns
    ):
        raise HTTPException(422, "Choose a legal move sequence for this roll.")
    return game, turns, TurnMove(player, dice, steps)


@app.post("/practice/position")
def practice_position(request: PracticeRequest) -> PracticeResult:
    game, turns, turn = _practice_turn(request, partial=False)
    ranked = ENGINE.rank_moves(
        board_state_before_move=game.board_state, dice_roll=turn.dice_roll,
        player_color=turn.player, win_only=_single_win_decides_match(game),
    )
    ranked = _apply_match_context_to_analysis(ranked, game, turn.player)
    feedback = None
    if request.moves is not None:
        feedback = _build_post_move_analysis(
            game.board_state, turn.dice_roll, turn.player, turn, game, ranked=ranked
        )
    return PracticeResult(
        sequences=[[(m.from_point, m.to_point) for m in play.moves] for play in turns],
        analysis=_serialize_move_analysis_result(ranked),
        feedback=feedback,
    )


@app.post("/practice/risk")
def practice_risk(request: PracticeRequest) -> HitRisk:
    game, _, turn = _practice_turn(request, partial=True)
    for step in turn.moves:
        game.board_state.apply_single_checker_move(step)
    return hit_risk(game.board_state, turn.player)


@app.post("/games/{game_id}/analysis", response_model=MoveAnalysisResponse)
def analyze_game_position(
    game_id: str, request: AnalyzePositionRequest | None = None
) -> MoveAnalysisResponse:
    game = _get_game_or_404(game_id)
    session = ONLINE_GAME_SESSIONS.get(game_id)
    if not game.winner and session and len(session.players) == 2:
        raise HTTPException(403, "Hints are unavailable during rated matches.")
    request = request or AnalyzePositionRequest()

    player = request.player or game.current_turn
    dice = request.dice_roll or _serialize_dice_roll(game.current_dice_roll)

    if dice is None:
        raise HTTPException(
            status_code=400,
            detail=(
                "Dice are required for move analysis. "
                "Either roll dice first or provide dice_roll in request body."
            ),
        )

    analysis = ENGINE.rank_moves(
        board_state_before_move=game.board_state,
        dice_roll=DiceRoll(die_1=dice.die_1, die_2=dice.die_2),
        player_color=player,
        win_only=_single_win_decides_match(game),
    )
    analysis = _apply_match_context_to_analysis(analysis, game=game, player=player)
    return _serialize_move_analysis_result(analysis)


@app.get("/games/{game_id}/legal-moves")
def get_legal_moves(
    game_id: str, compact: bool = False
) -> LegalMovesResponse | CompactMovesResponse:
    game = _get_game_or_404(game_id)
    _progress_computer_turn(game)

    if game.winner is not None or game.current_dice_roll is None:
        return CompactMovesResponse(sequences=[]) if compact else LegalMovesResponse(moves=[])

    legal_turns = game.board_state.generate_legal_turn_moves(
        player=game.current_turn,
        dice_roll=game.current_dice_roll,
        deduplicate_final_states=False,
    )
    if compact:
        return CompactMovesResponse(sequences=[
            [(move.from_point, move.to_point) for move in turn.moves]
            for turn in legal_turns
        ])
    return LegalMovesResponse(
        moves=[_serialize_turn_move(turn_move) for turn_move in legal_turns]
    )


@app.websocket("/ws/games/{game_id}")
async def game_updates_socket(websocket: WebSocket, game_id: str) -> None:
    game = _find_game(game_id)
    if game is None:
        await websocket.close(code=4404)
        return

    await BROADCASTS.connect(game_id, websocket)
    try:
        await websocket.send_json(
            {
                "type": "game_state",
                "game": _serialize_game_state(game).model_dump(mode="json"),
            }
        )
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        BROADCASTS.disconnect(game_id, websocket)
    except Exception:
        BROADCASTS.disconnect(game_id, websocket)


# ── Win/loss stats endpoints ─────────────────────────────────────────────
# Persist per-client match outcomes in SQLite. The frontend generates a
# UUID-style client_id on first visit and includes it in the URL so users
# stay anonymous while still getting a stable record across reloads.


class StatsRecordRequest(BaseModel):
    game_id: str
    mode: str = Field(..., description="VS_COMPUTER | ONLINE_MULTIPLAYER | LOCAL")
    outcome: str = Field(..., description="win | loss | played")


@app.get("/stats/{client_id}")
def get_stats(client_id: str) -> dict:
    return stats_db.get_stats(client_id)


@app.post("/stats/{client_id}/record")
def record_stats(client_id: str, body: StatsRecordRequest) -> dict:
    if body.mode not in ("VS_COMPUTER", "ONLINE_MULTIPLAYER", "LOCAL"):
        raise HTTPException(status_code=422, detail=f"Unknown mode: {body.mode}")
    if body.outcome not in ("win", "loss", "played"):
        raise HTTPException(status_code=422, detail=f"Unknown outcome: {body.outcome}")
    inserted = stats_db.record_outcome(
        client_id=client_id,
        game_id=body.game_id,
        mode=body.mode,  # type: ignore[arg-type]
        outcome=body.outcome,  # type: ignore[arg-type]
    )
    return {"recorded": inserted, "stats": stats_db.get_stats(client_id)}


@app.delete("/stats/{client_id}")
def reset_stats(client_id: str) -> dict:
    deleted = stats_db.reset_client(client_id)
    return {"deleted": deleted, "stats": stats_db.get_stats(client_id)}
