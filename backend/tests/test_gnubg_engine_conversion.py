from backend.app.domain import BoardState, PlayerColor, Point
from backend.app.engine import GnuBgEngine


def _set_point(
    board: BoardState, point_number: int, owner: PlayerColor, checker_count: int
) -> None:
    board.points[point_number - 1] = Point(owner=owner, checker_count=checker_count)


def test_initial_board_converts_to_expected_gnubg_rows_for_white() -> None:
    board = BoardState.initial()

    gnubg_board = GnuBgEngine.board_state_to_gnubg_board(
        board_state=board,
        player_color=PlayerColor.WHITE,
    )

    expected_row = [0] * 25
    expected_row[5] = 5
    expected_row[7] = 3
    expected_row[12] = 5
    expected_row[23] = 2

    assert gnubg_board[1] == expected_row
    assert gnubg_board[0] == expected_row


def test_conversion_handles_black_perspective_bar_and_borne_off_implicitly() -> None:
    board = BoardState.empty()
    _set_point(board, 4, PlayerColor.BLACK, 3)
    _set_point(board, 1, PlayerColor.BLACK, 2)
    _set_point(board, 20, PlayerColor.WHITE, 4)
    _set_point(board, 24, PlayerColor.WHITE, 1)
    board.bar_counts[PlayerColor.BLACK] = 2
    board.bar_counts[PlayerColor.WHITE] = 1
    board.borne_off_counts[PlayerColor.BLACK] = 8
    board.borne_off_counts[PlayerColor.WHITE] = 9

    gnubg_board = GnuBgEngine.board_state_to_gnubg_board(
        board_state=board,
        player_color=PlayerColor.BLACK,
    )
    opponent_row, player_row = gnubg_board

    # Player row is BLACK from BLACK perspective:
    # abs 4 -> perspective 21 -> idx 20
    # abs 1 -> perspective 24 -> idx 23
    assert player_row[20] == 3
    assert player_row[23] == 2
    assert player_row[24] == 2
    assert sum(player_row) == 15 - board.borne_off_counts[PlayerColor.BLACK]

    # Opponent row is WHITE from WHITE perspective.
    assert opponent_row[19] == 4
    assert opponent_row[23] == 1
    assert opponent_row[24] == 1
    assert sum(opponent_row) == 15 - board.borne_off_counts[PlayerColor.WHITE]



def test_native_move_probabilities_are_for_the_opponent(monkeypatch) -> None:
    from backend.app import engine
    from backend.app.domain import DiceRoll

    class Native:
        @staticmethod
        def key_of_board(rows):
            return str(rows)

    monkeypatch.setattr(engine, "gnubg_nn", Native)
    board = BoardState.initial()
    player = PlayerColor.WHITE
    dice = DiceRoll(3, 1)
    scores = {}
    for move in board.generate_legal_turn_moves(player, dice):
        after = board.copy()
        for step in move.moves:
            after.apply_single_checker_move(step)
        key = Native.key_of_board(GnuBgEngine.board_state_to_gnubg_board(after, PlayerColor.BLACK))
        scores[key] = ([0.25, 0.05, 0.01, 0.15, 0.02], 0.61)
    monkeypatch.setattr(engine, "_native_scores", lambda *_: scores)
    result = GnuBgEngine(use_rollout_for_ranking=False).rank_moves(board, dice, player)
    assert result.best_move.equity == 0.61
    assert result.best_move.evaluation.win_probability == 0.75
    assert result.best_move.evaluation.gammon_win_probability == 0.15
    assert result.best_move.evaluation.backgammon_lose_probability == 0.01


def test_native_failure_falls_back_to_legal_choices(monkeypatch) -> None:
    from backend.app import engine
    from backend.app.domain import DiceRoll
    import subprocess

    def crash(*args, **kwargs):
        raise subprocess.CalledProcessError(1, "native_scores")

    monkeypatch.setattr(engine, "gnubg_nn", object())
    monkeypatch.setattr(engine, "_native_scores", crash)
    board = BoardState.initial()
    dice = DiceRoll(5, 3)
    result = GnuBgEngine().rank_moves(board, dice, PlayerColor.WHITE)
    assert "fallback" in result.ranking_method
    assert result.best_move.move in board.generate_legal_turn_moves(PlayerColor.WHITE, dice)


def test_native_score_cache_includes_depth_roll_and_scoring_mode(monkeypatch) -> None:
    import json
    from backend.app import engine
    from types import SimpleNamespace

    calls = []

    def run(*args, **kwargs):
        calls.append(kwargs["input"])
        return SimpleNamespace(stdout='{"key": [[0.5,0,0,0,0],0]}')

    monkeypatch.setattr(engine.subprocess, "run", run)
    engine._native_scores.cache_clear()
    rows = ((1,), (2,))
    try:
        engine._native_scores(rows, (3, 1), 2)
        engine._native_scores(rows, (3, 1), 2)
        engine._native_scores(rows, (3, 1), 1)
        engine._native_scores(rows, (5, 1), 2)
        engine._native_scores(rows[::-1], (3, 1), 2)
        engine._native_scores(rows, (3, 1), 2, True)
        engine._native_scores(rows, (3, 1), 2, True)
        assert len(calls) == 5
        assert json.loads(calls[0])[-1] is False
        assert json.loads(calls[-1])[-1] is True
    finally:
        engine._native_scores.cache_clear()


def test_forced_bear_off_skips_native_search(monkeypatch) -> None:
    from backend.app import engine
    from backend.app.domain import DiceRoll

    monkeypatch.setattr(engine, "gnubg_nn", object())
    calls = []
    monkeypatch.setattr(engine, "_native_scores", lambda *args: calls.append(args))
    board = BoardState.empty()
    board.borne_off_counts[PlayerColor.WHITE] = 14
    _set_point(board, 1, PlayerColor.WHITE, 1)
    _set_point(board, 20, PlayerColor.BLACK, 15)
    result = GnuBgEngine(n_plies=2).rank_moves(board, DiceRoll(3, 1), PlayerColor.WHITE)
    assert not calls
    assert len(result.candidates) == 1
    assert result.best_move.resulting_board.borne_off_counts[PlayerColor.WHITE] == 15
    assert result.ranking_method.startswith("Forced play")
