import pytest
from pydantic import TypeAdapter

from backend.app.domain.backgammon import BoardState, DiceRoll, GameMode, GameState, PlayerColor


WHITE = PlayerColor.WHITE
BLACK = PlayerColor.BLACK


def test_only_the_current_player_can_double_before_rolling():
    game = GameState.new_game("turn", GameMode.LOCAL, match_length=5)
    assert game.cube_block_reason(WHITE) is None
    assert "current player" in game.cube_block_reason(BLACK)

    game.current_dice_roll = DiceRoll(4, 2)
    assert "before rolling" in game.cube_block_reason(WHITE)
    game.current_dice_roll = None
    game.cube_offered_by = WHITE
    assert "pending" in game.cube_block_reason(WHITE)
    game.cube_offered_by = None
    game.winner = WHITE
    assert "finished" in game.cube_block_reason(WHITE)


def test_single_point_match_has_no_cube_or_crawford_game():
    game = GameState.new_game("single", GameMode.LOCAL)
    assert "one-point" in game.cube_block_reason(WHITE)
    assert not game.is_crawford and not game.crawford_used


def test_only_owner_can_redouble_even_if_both_players_need_more_points():
    game = GameState.new_game("owner", GameMode.LOCAL, match_length=9)
    game.cube_value = 8
    game.cube_owner = BLACK
    assert "own the cube" in game.cube_block_reason(WHITE)
    game.current_turn = BLACK
    assert game.cube_block_reason(BLACK) is None  # An offer to 16 matters at 0–0.
    game.score_black = 1
    assert "already wins" in game.cube_block_reason(BLACK)


@pytest.mark.parametrize("leader", [WHITE, BLACK])
def test_crawford_disables_one_game_then_trailer_can_double(leader):
    trailer = BoardState.opponent(leader)
    game = GameState.new_game("crawford", GameMode.LOCAL, match_length=5)
    game.score_white = game.score_black = 2
    game.start_next_cube_game()
    assert not game.is_crawford and not game.crawford_used

    # The opponent drops a redouble, bringing the leader to one away.
    game.current_turn = game.cube_owner = game.cube_offered_by = leader
    game.cube_value = 2
    game.score_white, game.score_black = (4, 2) if leader == WHITE else (2, 4)
    game.start_next_cube_game()
    assert game.cube_value == 1 and game.cube_owner is None and game.cube_offered_by is None
    assert game.is_crawford and game.crawford_used
    for player in (leader, trailer):
        game.current_turn = player
        assert "Crawford" in game.cube_block_reason(player)

    # Resuming during Crawford must not disable doubling for a second game.
    adapter = TypeAdapter(GameState)
    game = adapter.validate_json(adapter.dump_json(game))
    assert game.is_crawford and game.crawford_used
    game.score_white, game.score_black = (4, 3) if leader == WHITE else (3, 4)
    game.start_next_cube_game()
    assert not game.is_crawford and game.crawford_used
    game.current_turn = leader
    assert "already wins" in game.cube_block_reason(leader)
    game.current_turn = trailer
    assert game.cube_block_reason(trailer) is None

    game.score_white = game.score_black = 4
    game.start_next_cube_game()
    assert not game.is_crawford and game.crawford_used
    for player in (leader, trailer):
        game.current_turn = player
        assert "already wins" in game.cube_block_reason(player)


def test_pre_crawford_snapshots_load_without_new_fields():
    adapter = TypeAdapter(GameState)
    data = adapter.dump_python(GameState.new_game("old", GameMode.LOCAL, match_length=5))
    del data["is_crawford"], data["crawford_used"]
    game = adapter.validate_python(data)
    assert not game.is_crawford and not game.crawford_used
    assert game.cube_block_reason(WHITE) is None
