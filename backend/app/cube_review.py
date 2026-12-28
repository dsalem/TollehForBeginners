"""Review each side of a cube offer from the original pre-roll position."""

from dataclasses import dataclass
from threading import BoundedSemaphore
from typing import Literal

from .cube import evaluate_cube
from .domain import BoardState, CubeDecision, GameMode, GameState, PlayerColor


Action = Literal["roll", "double", "take", "pass"]
# GNU's single-precision values can differ slightly even for equivalent lines.
TIE_MARGIN = 0.0001
PAGE_SIZE = 10
_workers = BoundedSemaphore(2)


@dataclass(frozen=True)
class ReviewedDecision:
    game_number: int
    turn_index: int
    has_checker_turn: bool
    board_before: BoardState
    score: dict[PlayerColor, int]
    cube_value: int
    cube_owner: PlayerColor | None
    player: PlayerColor
    action: Action
    recommended: Action
    verdict: Literal["correct", "error", "close"]
    source: Literal["gnu", "estimate"]
    too_good: bool
    played_chance: float | None
    alternative_chance: float | None
    response: Literal["take", "pass"] | None
    expected_response: Literal["take", "pass"]


@dataclass(frozen=True)
class CubeReview:
    decisions: list[ReviewedDecision]
    next_offset: int | None
    total: int  # Number of pre-roll positions, each with one or two decisions.
    partial: bool


def review_position(entry: CubeDecision, length: int, *, resigned: bool = False) -> list[ReviewedDecision]:
    # Deliberately reconstruct only what the players knew. The final score,
    # actual reply, future rolls and subsequent checker moves are unavailable.
    position = GameState(
        game_id="review", mode=GameMode.LOCAL, current_turn=entry.player,
        board_state=entry.board_before, match_length=length,
        score_white=entry.score_white, score_black=entry.score_black,
        cube_value=entry.cube_value, cube_owner=entry.cube_owner,
    )
    ev = evaluate_cube(position)
    roll, take, drop = ev.no_double, ev.double_take, ev.double_pass
    # An offer must stand up to the opponent's stronger reply, even if the
    # opponent actually blundered. Both response chances then change sides.
    double = min(take, drop) if take is not None and drop is not None else None

    def grade(
        player: PlayerColor, action: Action, other: Action, recommended: Action,
        played: float | None, alternative: float | None,
    ) -> ReviewedDecision:
        verdict = "correct" if action == recommended else "error"
        if played is not None and alternative is not None:
            if abs(played - alternative) <= TIE_MARGIN:
                verdict = "close"
            else:
                recommended = action if played > alternative else other
                verdict = "correct" if played > alternative else "error"
        return ReviewedDecision(
            game_number=entry.game_number, turn_index=entry.turn_index,
            has_checker_turn=entry.response != "pass" and not resigned,
            board_before=entry.board_before,
            score={PlayerColor.WHITE: entry.score_white, PlayerColor.BLACK: entry.score_black},
            cube_value=entry.cube_value, cube_owner=entry.cube_owner,
            player=player, action=action, recommended=recommended, verdict=verdict,
            source=ev.source, too_good=ev.too_good and player == entry.player,
            played_chance=played, alternative_chance=alternative, response=entry.response,
            expected_response="take" if ev.take else "pass",
        )

    best = "double" if ev.double else "roll"
    if entry.response is None:
        return [grade(entry.player, "roll", "double", best, roll, double)]

    offer = grade(entry.player, "double", "roll", best, double, roll)
    receiver = BoardState.opponent(entry.player)
    take_chance = 1 - take if take is not None else None
    pass_chance = 1 - drop if drop is not None else None
    best_reply = "take" if ev.take else "pass"
    if entry.response == "take":
        reply = grade(receiver, "take", "pass", best_reply, take_chance, pass_chance)
    else:
        reply = grade(receiver, "pass", "take", best_reply, pass_chance, take_chance)
    return [offer, reply]


def review_page(game: GameState, offset: int) -> CubeReview:
    # Bound each request so even long matches can load progressively.
    entries = game.cube_history
    end = min(offset + PAGE_SIZE, len(entries))
    # A resignation consumes no checker turn. The next game can reuse its index.
    resigned = {(r.game_number, r.turn_index) for r in game.resignations}
    with _workers:
        decisions = [
            row for entry in entries[offset:end]
            for row in review_position(
                entry, game.match_length, resigned=(entry.game_number, entry.turn_index) in resigned,
            )
        ]
    return CubeReview(decisions, end if end < len(entries) else None, len(entries),
                      partial=not game.cube_history_complete)
