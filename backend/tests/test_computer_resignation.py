"""The computer should play out a real chance of winning or saving the gammon."""

import pytest

from backend.app import engine, resignation
from backend.app.domain import BoardState, GameMode, GameState, PlayerColor, Point


WHITE, BLACK = PlayerColor.WHITE, PlayerColor.BLACK


def race(white=5, black=9, black_point=19):
    board = BoardState.empty()
    board.points[3] = Point(WHITE, white)
    board.points[black_point - 1] = Point(BLACK, black)
    board.borne_off_counts = {WHITE: 15 - white, BLACK: 15 - black}
    return GameState(
        game_id="race", mode=GameMode.VS_COMPUTER, current_turn=BLACK,
        match_length=5, board_state=board,
    )


@pytest.mark.parametrize("chances,expected", [
    ((0.005, 0.0), 1),
    ((0.0051, 0.0), None),
    ((0.0, 0.53), None),
    ((0.0, 0.994), None),
    ((0.0, 0.995), 2),
    (None, None),
])
def test_concedes_only_when_the_value_is_clear(monkeypatch, chances, expected):
    game = race(black=15)

    def evaluate(rows):
        assert rows[0][3] == 5 and rows[1][5] == 15  # Black rolls next.
        return chances

    monkeypatch.setattr(resignation, "race_probabilities", evaluate)
    offer = resignation.computer_resignation(game)
    assert (offer.multiplier if offer else None) == expected


def test_match_winning_single_overrides_a_possible_gammon(monkeypatch):
    game = race(black=15)
    game.score_white, game.cube_value = 3, 2
    monkeypatch.setattr(resignation, "race_probabilities", lambda rows: (0.001, 0.76))
    offer = resignation.computer_resignation(game)
    assert offer.multiplier == 1 and offer.points == 2


def test_no_offer_in_contact_on_bar_or_with_a_winning_roll(monkeypatch):
    monkeypatch.setattr(resignation, "race_probabilities", lambda rows: pytest.fail("unexpected search"))
    assert resignation.computer_resignation(race(white=1, black_point=3)) is None
    game = race(white=1, black=14)
    game.board_state.bar_counts[BLACK] = 1
    game.board_state.borne_off_counts[BLACK] = 0
    assert resignation.computer_resignation(game) is None
    assert resignation.computer_resignation(race(white=1, black=4)) is None  # Double six wins.
    assert resignation.computer_resignation(race(white=1, black=15, black_point=5)) is None  # Backgammon.


def test_can_improve_declined_offer_and_resets_for_new_game(monkeypatch):
    game = race(white=1, black=15, black_point=12)
    game.declined_computer_multiplier = 1
    monkeypatch.setattr(resignation, "race_probabilities", lambda rows: pytest.fail("unnecessary search"))
    assert resignation.computer_resignation(game).multiplier == 2
    game.declined_computer_multiplier = 2
    assert resignation.computer_resignation(game) is None
    game.start_next_cube_game()
    assert game.declined_computer_multiplier == 0


def test_failed_native_search_never_trusts_the_basic_estimate(monkeypatch):
    game = race(white=1, black=8)
    monkeypatch.setattr(engine.GnuBgEngine, "is_available", staticmethod(lambda: True))

    def failed(*args):
        raise OSError("unavailable")

    monkeypatch.setattr(engine, "_native_search", failed)
    assert resignation.computer_resignation(game) is None


@pytest.mark.skipif(not engine.GnuBgEngine.is_available(), reason="GNU Backgammon not installed")
def test_native_race_estimates_for_single_close_finish_and_uncertain_gammon():
    game = race()
    game.board_state.points[3] = Point(WHITE, 2)
    for p in (2, 3, 5):
        game.board_state.points[p - 1] = Point(WHITE, 1)
    assert resignation.computer_resignation(game).multiplier == 1
    assert resignation.computer_resignation(race(white=9, black=10)) is None
    game = race(white=1, black=15)
    game.board_state.points[3] = Point()
    game.board_state.points[0] = Point(WHITE, 1)
    # Black cannot win. Some rolls still save the gammon.
    assert resignation.computer_resignation(game) is None
