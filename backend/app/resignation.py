"""Computer resignation offers with Black on roll."""

from typing import Literal

from .domain import GameState, PlayerColor, Resignation
from .engine import GnuBgEngine, resignation_probabilities


MAX_COMEBACK = 0.005


def _loss_multiplier(game: GameState) -> Literal[1, 2] | None:
    board = game.board_state
    single_enough = (
        game.score_white + game.cube_value >= game.match_length
        or board.borne_off_counts[PlayerColor.BLACK] > 0
    )
    if game.declined_computer_multiplier >= (1 if single_enough else 2):
        return None

    # Each row runs from its side's ace point to the bar. With contact left,
    # wait until White has started bearing off and let GNU account for hits.
    white, black = GnuBgEngine.board_state_to_gnubg_board(board, PlayerColor.BLACK)
    if white[-1] or not any(white) or not any(black):
        return None
    white_back = max(i for i, n in enumerate(white, 1) if n)
    black_back = max(i for i, n in enumerate(black, 1) if n)
    contact = white_back + black_back >= 25
    if contact and not board.borne_off_counts[PlayerColor.WHITE]:
        return None
    if not single_enough and black_back > 18 and game.score_white + 2 * game.cube_value < game.match_length:
        # A backgammon could still be worth more than the largest offer.
        return None

    # Black goes first. Count the fewest individual sixes to bring everyone
    # home, then one die per checker to finish. Always play a possible last roll.
    home_moves = sum((i // 6) * n for i, n in enumerate(black))
    finish_moves = home_moves + sum(black)
    if finish_moves <= 4:
        return None

    # Even the slowest unobstructed roll removes at least two pips unless
    # White finishes. These bounds work even without the native evaluator.
    white_pips = sum(i * n for i, n in enumerate(white, 1))
    black_budget = 4 * ((white_pips + 1) // 2)
    if not contact and finish_moves > black_budget:
        if single_enough:
            return 1
        if home_moves + 1 > black_budget:
            return 2

    # Only search when Black trails. Never consult the dice sequence.
    if sum(i * n for i, n in enumerate(black, 1)) <= white_pips:
        return None
    chances = resignation_probabilities((tuple(white), tuple(black)))
    if chances is None:
        return None
    win, lose_gammon = chances
    if win > MAX_COMEBACK:
        return None
    if single_enough or lose_gammon <= MAX_COMEBACK:
        return 1
    if lose_gammon >= 1 - MAX_COMEBACK:
        return 2
    # The result looks settled but saving the gammon is still in play.
    return None


def computer_resignation(game: GameState) -> Resignation | None:
    multiplier = _loss_multiplier(game)
    if multiplier is None or multiplier <= game.declined_computer_multiplier:
        return None
    return Resignation(
        player=PlayerColor.BLACK, multiplier=multiplier, points=game.cube_value * multiplier,
        turn_index=len(game.turn_history), game_number=len(game.opening_turns), dice_roll=None,
    )
