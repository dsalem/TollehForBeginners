from collections.abc import Iterator
from copy import deepcopy

import pytest
from fastapi.testclient import TestClient

from backend.app.domain import (
    BoardState,
    ComputerDifficulty,
    DiceRoll,
    GameMode,
    GameState,
    PlayerColor,
    Point,
    SingleCheckerMove,
    TurnMove,
)
from backend.app.engine import DummyEngine, EvaluationResult, MoveAnalysisResult, MoveCandidate
from backend.app.main import (
    GAME_MOVE_HISTORY,
    IN_MEMORY_GAMES,
    ONLINE_GAME_SESSIONS,
    ONLINE_LOBBIES,
    app,
)
import backend.app.main as main_module

client = TestClient(app)


@pytest.fixture(autouse=True)
def _clear_in_memory_state() -> None:
    IN_MEMORY_GAMES.clear()
    ONLINE_LOBBIES.clear()
    ONLINE_GAME_SESSIONS.clear()
    GAME_MOVE_HISTORY.clear()


def _dice_sequence(*values: int) -> Iterator[int]:
    for value in values:
        yield value


def test_create_and_get_game() -> None:
    create_response = client.post("/games", json={"mode": "LOCAL"})
    assert create_response.status_code == 201

    created = create_response.json()
    game_id = created["game_id"]
    assert created["mode"] == "LOCAL"
    assert created["current_turn"] in ("WHITE", "BLACK")
    assert created["current_dice_roll"] is not None

    get_response = client.get(f"/games/{game_id}")
    assert get_response.status_code == 200
    fetched = get_response.json()
    assert fetched["game_id"] == game_id
    assert fetched["mode"] == "LOCAL"


def test_roll_sets_current_player_dice(monkeypatch) -> None:
    sequence = _dice_sequence(3, 6)
    monkeypatch.setattr("backend.app.main.randint", lambda _a, _b: next(sequence))

    create_response = client.post("/games", json={"mode": "VS_COMPUTER"})
    game_id = create_response.json()["game_id"]

    game_response = client.get(f"/games/{game_id}")
    assert game_response.status_code == 200
    body = game_response.json()
    assert body["current_turn"] == "BLACK"
    assert body["current_dice_roll"] == {"die_1": 6, "die_2": 3}


def test_move_applies_legal_turn_and_switches_turn(monkeypatch) -> None:
    create_response = client.post("/games", json={"mode": "LOCAL"})
    game_id = create_response.json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]
    game.current_turn = PlayerColor.WHITE
    game.current_dice_roll = DiceRoll(die_1=1, die_2=2)

    move_payload = {
        "player": "WHITE",
        "dice_roll": {"die_1": 1, "die_2": 2},
        "moves": [
            {"from_point": 24, "to_point": 23},
            {"from_point": 23, "to_point": 21},
        ],
    }
    move_response = client.post(f"/games/{game_id}/move", json=move_payload)
    assert move_response.status_code == 200

    body = move_response.json()
    assert body["current_turn"] == "BLACK"
    assert body["turn_number"] == 2
    assert body["current_dice_roll"] is None
    assert len(body["turn_history"]) == 1
    assert len(body["move_history"]) == 1
    assert body["move_history"][0]["player"] == "WHITE"
    assert body["move_history"][0]["board_before"]["points"][23]["checker_count"] == 2
    assert body["move_history"][0]["board_after"]["points"][20]["checker_count"] == 1
    assert body["move_history"][0]["timestamp"]


def test_move_before_roll_returns_validation_error() -> None:
    create_response = client.post("/games", json={"mode": "LOCAL"})
    game_id = create_response.json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]
    game.current_dice_roll = None

    move_payload = {
        "player": "WHITE",
        "dice_roll": {"die_1": 1, "die_2": 2},
        "moves": [{"from_point": 24, "to_point": 23}],
    }
    move_response = client.post(f"/games/{game_id}/move", json=move_payload)
    assert move_response.status_code == 400
    assert "Cannot apply move before rolling dice" in move_response.json()["detail"]


def test_illegal_turn_move_returns_legal_move_options(monkeypatch) -> None:
    create_response = client.post("/games", json={"mode": "LOCAL"})
    game_id = create_response.json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]
    game.current_turn = PlayerColor.WHITE
    game.current_dice_roll = DiceRoll(die_1=1, die_2=2)

    illegal_payload = {
        "player": "WHITE",
        "dice_roll": {"die_1": 1, "die_2": 2},
        "moves": [
            {"from_point": 1, "to_point": 2},
            {"from_point": 2, "to_point": 4},
        ],
    }
    move_response = client.post(f"/games/{game_id}/move", json=illegal_payload)
    assert move_response.status_code == 400

    detail = move_response.json()["detail"]
    assert detail["message"] == "Submitted turn move is not legal for the current board and dice."
    assert isinstance(detail["legal_moves"], list)
    assert detail["legal_moves"]


def test_move_accepts_alternative_legal_order_not_in_deduped_display() -> None:
    create_response = client.post("/games", json={"mode": "LOCAL"})
    game_id = create_response.json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]

    board = BoardState.empty()
    board.points[5] = Point(owner=PlayerColor.WHITE, checker_count=1)  # point 6
    board.points[0] = Point(owner=PlayerColor.WHITE, checker_count=1)  # point 1
    game.board_state = board
    game.current_turn = PlayerColor.WHITE
    game.current_dice_roll = DiceRoll(die_1=6, die_2=1)

    payload = {
        "player": "WHITE",
        "dice_roll": {"die_1": 6, "die_2": 1},
        "moves": [
            {"from_point": 1, "to_borne_off": True},
            {"from_point": 6, "to_borne_off": True},
        ],
    }

    move_response = client.post(f"/games/{game_id}/move", json=payload)
    assert move_response.status_code == 200
    response_body = move_response.json()
    assert response_body["board_state"]["borne_off_counts"]["WHITE"] == 2


def test_move_endpoint_accepts_pass_when_no_legal_moves_exist() -> None:
    create_response = client.post("/games", json={"mode": "LOCAL"})
    game_id = create_response.json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]

    board = BoardState.empty()
    board.bar_counts[PlayerColor.WHITE] = 1
    board.points[23] = Point(owner=PlayerColor.BLACK, checker_count=2)  # point 24
    board.points[22] = Point(owner=PlayerColor.BLACK, checker_count=2)  # point 23
    game.board_state = board
    game.current_turn = PlayerColor.WHITE
    game.current_dice_roll = DiceRoll(die_1=1, die_2=2)

    move_response = client.post(
        f"/games/{game_id}/move",
        json={
            "player": "WHITE",
            "dice_roll": {"die_1": 1, "die_2": 2},
            "moves": [],
        },
    )
    assert move_response.status_code == 200
    body = move_response.json()
    assert body["current_turn"] == "BLACK"
    assert body["turn_number"] == 2
    assert body["current_dice_roll"] is None
    assert body["turn_history"][-1]["moves"] == []
    assert body["post_move_analysis"]["equity_loss"] == 0.0


def test_vs_computer_auto_plays_after_human_turn(monkeypatch) -> None:
    # Start with White so we don't inherit a pending Black opening move
    # with a real-time deadline before this test installs its fake clock.
    opening = _dice_sequence(5, 2)
    monkeypatch.setattr("backend.app.main.randint", lambda _a, _b: next(opening))
    create_response = client.post("/games", json={"mode": "VS_COMPUTER"})
    game_id = create_response.json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]
    game.current_turn = PlayerColor.WHITE
    game.current_dice_roll = DiceRoll(die_1=1, die_2=2)

    dice_sequence = _dice_sequence(3, 4)
    monkeypatch.setattr("backend.app.main.randint", lambda _a, _b: next(dice_sequence))
    monkeypatch.setattr(main_module, "choices", lambda options, **kwargs: options[:1])

    player_move_payload = {
        "player": "WHITE",
        "dice_roll": {"die_1": 1, "die_2": 2},
        "moves": [
            {"from_point": 24, "to_point": 23},
            {"from_point": 23, "to_point": 21},
        ],
    }
    time_sequence = _dice_sequence(100, 101, 102, 103, 104, 105, 106)
    monkeypatch.setattr("backend.app.main.monotonic", lambda: next(time_sequence))

    move_response = client.post(f"/games/{game_id}/move", json=player_move_payload)
    assert move_response.status_code == 200
    staged = move_response.json()
    assert staged["current_turn"] == "BLACK"
    assert staged["computer_turn_phase"] in (None, "IDLE", "THINKING", "ROLLING")
    assert staged["current_dice_roll"] is None

    body = staged
    for _ in range(6):
        step_response = client.post(f"/games/{game_id}/computer/step")
        assert step_response.status_code == 200
        body = step_response.json()
        if body["current_turn"] == "WHITE":
            break
    assert body["current_turn"] == "WHITE"
    assert body["turn_number"] == 3
    assert body["current_dice_roll"] is None
    assert len(body["turn_history"]) == 2
    assert body["turn_history"][0]["player"] == "WHITE"
    assert body["turn_history"][1]["player"] == "BLACK"
    assert body["turn_history"][1]["dice_roll"] == {"die_1": 3, "die_2": 4}
    assert body["post_move_analysis"] is None
    assert body["move_history"][1]["analysis_result"]["your_move"] == body["turn_history"][1]


def test_computer_pr_grades_actual_play_separately_from_move_selection(monkeypatch):
    # Even Expert can disagree with the deeper reviewer. Give the computer
    # its first choice, then have the reviewer prefer a different outcome.
    monkeypatch.setattr(main_module, "SNAPSHOTS", None)
    dice = iter([1, 3])
    monkeypatch.setattr(main_module, "randint", lambda a, b: next(dice))
    monkeypatch.setattr(main_module, "monotonic", lambda: now)
    now = 1
    path = "/games/" + client.post("/games", json={
        "mode": "VS_COMPUTER", "computer_difficulty": "EXPERT",
    }).json()["game_id"]
    options = DummyEngine().rank_moves(BoardState.initial(), DiceRoll(3, 1), PlayerColor.BLACK)
    chosen, other = options.candidates[:2]
    chosen.evaluation.win_probability = 0.54
    other.evaluation.win_probability = 0.46
    pick = MoveAnalysisResult(chosen, [chosen, other])
    monkeypatch.setattr(main_module.COMPUTER_RANKING_ENGINE, "rank_moves", lambda **kw: pick)
    reviews = []

    def grade(**kwargs):
        reviews.append(kwargs)
        assert kwargs["win_only"] and kwargs["player_color"] == PlayerColor.BLACK
        played, best = deepcopy((chosen, other))
        played.evaluation.win_probability = 0.47
        best.evaluation.win_probability = 0.54
        return MoveAnalysisResult(best, [best, played])

    monkeypatch.setattr(main_module.ENGINE, "rank_moves", grade)
    assert client.post(path + "/computer/step").json()["move_history"] == []
    now += 1
    played = client.post(path + "/computer/step").json()
    result = played["move_history"][0]["analysis_result"]
    assert len(reviews) == 1
    assert reviews[0]["board_state_before_move"] == BoardState.initial()
    assert result["your_move"] == played["last_computer_move"]
    assert result["best_move"] != result["your_move"]
    assert result["equity_loss"] == pytest.approx(0.14)
    assert result["classification"] == "BLUNDER"
    assert result["explanation"] is None
    assert played["post_move_analysis"] is None
    # Finish the one-point match without adding a human grade to this review.
    game = IN_MEMORY_GAMES[played["game_id"]]
    game.board_state = BoardState.empty()
    game.board_state.points[0] = Point(PlayerColor.WHITE, 1)
    game.board_state.points[23] = Point(PlayerColor.BLACK, 1)
    game.board_state.borne_off_counts.update({PlayerColor.WHITE: 14, PlayerColor.BLACK: 14})
    game.current_dice_roll = DiceRoll(2, 1)
    monkeypatch.setattr(main_module, "_build_post_move_analysis", lambda **kwargs: None)
    finished = client.post(path + "/move", json={
        "player": "WHITE", "dice_roll": {"die_1": 2, "die_2": 1},
        "moves": [{"from_point": 1, "to_borne_off": True}],
    }).json()
    assert finished["winner"] == "WHITE"
    assert finished["move_history"][0]["analysis_result"] == result
    assert finished["post_game_review"]["blunders"] == 0
    assert finished["post_game_review"]["worst_move"] is None
    assert client.get(path + "/computer-review").json() == {}
    assert len(reviews) == 1


def test_computer_forced_pass_counts_like_a_human_pass(monkeypatch):
    monkeypatch.setattr(main_module, "SNAPSHOTS", None)
    game = GameState.new_game("pass", GameMode.VS_COMPUTER, PlayerColor.BLACK)
    game.board_state = BoardState.empty()
    game.board_state.bar_counts[PlayerColor.BLACK] = 1
    game.board_state.points[:2] = [Point(PlayerColor.WHITE, 2), Point(PlayerColor.WHITE, 2)]
    game.current_dice_roll = DiceRoll(1, 2)
    main_module._progress_computer_turn(game)
    game.computer_turn_ready_at = 0
    main_module._progress_computer_turn(game)
    entry = GAME_MOVE_HISTORY[game.game_id][0]
    assert entry.move_played.moves == []
    assert entry.analysis_result.classification == "GOOD"
    assert entry.analysis_result.equity_loss == 0


def test_old_computer_grades_use_original_score_cube_and_board(monkeypatch):
    monkeypatch.setattr(main_module, "SNAPSHOTS", None)
    path = "/games/" + client.post("/games", json={
        "mode": "VS_COMPUTER", "match_length": 5,
    }).json()["game_id"]
    game = IN_MEMORY_GAMES[path.split("/")[-1]]
    assert client.get(path + "/computer-review").status_code == 409
    game.winner, game.score_white = PlayerColor.WHITE, 5
    game.board_state = BoardState.empty()
    before = BoardState.initial()
    play = before.generate_legal_turn_moves(PlayerColor.BLACK, DiceRoll(6, 2))[0]
    for context in [(3, 1, 2), None]:
        game.turn_history.append(play)
        main_module._record_turn_history_entry(
            game=game, player=play.player, dice_roll=play.dice_roll, move_played=play,
            board_before=before, board_after=game.board_state, analysis_result=None,
            match_context=context,
        )
    seen = []
    original = main_module._grade_play

    def check_context(position, move):
        seen.append((position.score_white, position.score_black, position.cube_value))
        assert position.board_state == before
        return original(position, move)

    monkeypatch.setattr(main_module, "_grade_play", check_context)
    monkeypatch.setattr(main_module, "ENGINE", DummyEngine())
    response = client.get(path + "/computer-review")
    assert response.status_code == 200
    assert list(response.json()) == ["0"]
    assert seen == [(4, 2, 2)]
    assert response.json()["0"]["your_move"] == main_module._serialize_turn_move(play).model_dump(mode="json")
    assert game.score_white == 5 and game.winner == PlayerColor.WHITE
    assert client.get(path + "/computer-review").json() == response.json()
    assert len(seen) == 1


def test_roll_endpoint_rejects_manual_roll_on_computer_turn() -> None:
    create_response = client.post("/games", json={"mode": "VS_COMPUTER"})
    game_id = create_response.json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]

    game.current_turn = PlayerColor.BLACK
    game.current_dice_roll = None

    roll_response = client.post(f"/games/{game_id}/roll")
    assert roll_response.status_code == 400
    assert roll_response.json()["detail"] == "Computer rolls automatically during its turn."


def test_analysis_endpoint_uses_current_turn_and_current_dice(monkeypatch) -> None:
    create_response = client.post("/games", json={"mode": "LOCAL"})
    game_id = create_response.json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]
    game.current_turn = PlayerColor.WHITE
    game.current_dice_roll = DiceRoll(die_1=1, die_2=2)

    analysis_response = client.post(f"/games/{game_id}/analysis", json={})
    assert analysis_response.status_code == 200

    body = analysis_response.json()
    assert "best_move" in body
    assert isinstance(body["candidates"], list)
    assert body["candidates"]
    assert body["best_move"]["equity"] == body["candidates"][0]["equity"]
    assert "ranking_method" in body
    assert "rollout_used" in body


def test_analysis_endpoint_accepts_explicit_dice_roll() -> None:
    create_response = client.post("/games", json={"mode": "LOCAL"})
    game_id = create_response.json()["game_id"]

    analysis_response = client.post(
        f"/games/{game_id}/analysis",
        json={"player": "WHITE", "dice_roll": {"die_1": 3, "die_2": 5}},
    )
    assert analysis_response.status_code == 200
    body = analysis_response.json()
    assert isinstance(body["candidates"], list)
    assert "ranking_method" in body


def test_move_response_includes_post_move_analysis(monkeypatch) -> None:
    create_response = client.post("/games", json={"mode": "LOCAL", "match_length": 5})
    game_id = create_response.json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]
    game.current_turn = PlayerColor.WHITE
    game.current_dice_roll = DiceRoll(die_1=2, die_2=1)

    def fake_rank_moves(
        board_state_before_move,
        dice_roll,
        player_color,
        deduplicate_final_states=True,
        *,
        win_only=False,
    ):
        assert not win_only
        _ = board_state_before_move
        _ = deduplicate_final_states
        best_move = TurnMove(
            player=player_color,
            dice_roll=dice_roll,
            moves=[
                SingleCheckerMove(player=player_color, from_point=24, to_point=23),
                SingleCheckerMove(player=player_color, from_point=23, to_point=21),
            ],
        )
        user_move = TurnMove(
            player=player_color,
            dice_roll=dice_roll,
            moves=[
                SingleCheckerMove(player=player_color, from_point=24, to_point=22),
                SingleCheckerMove(player=player_color, from_point=22, to_point=21),
            ],
        )
        best_eval = EvaluationResult(
            equity=0.2,
            win_probability=0.6,
            gammon_win_probability=0.1,
            backgammon_win_probability=0.02,
            lose_probability=0.4,
            gammon_lose_probability=0.05,
            backgammon_lose_probability=0.01,
        )
        user_eval = EvaluationResult(
            equity=0.12,
            win_probability=0.54,
            gammon_win_probability=0.08,
            backgammon_win_probability=0.015,
            lose_probability=0.46,
            gammon_lose_probability=0.06,
            backgammon_lose_probability=0.012,
        )
        best_candidate = MoveCandidate(
            move=best_move,
            resulting_board=BoardState.empty(),
            evaluation=best_eval,
            equity=best_eval.equity,
        )
        user_candidate = MoveCandidate(
            move=user_move,
            resulting_board=BoardState.empty(),
            evaluation=user_eval,
            equity=user_eval.equity,
        )
        return MoveAnalysisResult(best_move=best_candidate, candidates=[best_candidate, user_candidate])

    monkeypatch.setattr("backend.app.main.ENGINE.rank_moves", fake_rank_moves)

    move_payload = {
        "player": "WHITE",
        "dice_roll": {"die_1": 2, "die_2": 1},
        "moves": [
            {"from_point": 24, "to_point": 22},
            {"from_point": 22, "to_point": 21},
        ],
    }
    move_response = client.post(f"/games/{game_id}/move", json=move_payload)
    assert move_response.status_code == 200

    post_move_analysis = move_response.json()["post_move_analysis"]
    assert post_move_analysis is not None
    assert post_move_analysis["best_move"]["moves"] == [
        {
            "player": "WHITE",
            "from_point": 24,
            "to_point": 23,
            "from_bar": False,
            "to_borne_off": False,
        },
        {
            "player": "WHITE",
            "from_point": 23,
            "to_point": 21,
            "from_bar": False,
            "to_borne_off": False,
        },
    ]
    assert post_move_analysis["your_move"]["moves"] == [
        {
            "player": "WHITE",
            "from_point": 24,
            "to_point": 22,
            "from_bar": False,
            "to_borne_off": False,
        },
        {
            "player": "WHITE",
            "from_point": 22,
            "to_point": 21,
            "from_bar": False,
            "to_borne_off": False,
        },
    ]
    assert abs(post_move_analysis["equity_loss"] - 0.08) < 1e-9
    assert post_move_analysis["classification"] == "ERROR"
    assert "ranking_method" in post_move_analysis


def test_post_move_analysis_matches_equivalent_final_board_when_order_differs(
    monkeypatch,
) -> None:
    IN_MEMORY_GAMES.clear()

    create_response = client.post("/games", json={"mode": "LOCAL"})
    game_id = create_response.json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]

    board = BoardState.empty()
    board.points[7] = Point(owner=PlayerColor.WHITE, checker_count=1)  # point 8
    board.points[6] = Point(owner=PlayerColor.WHITE, checker_count=1)  # point 7
    game.board_state = board
    game.current_turn = PlayerColor.WHITE
    game.current_dice_roll = DiceRoll(die_1=4, die_2=1)

    submitted_move = TurnMove(
        player=PlayerColor.WHITE,
        dice_roll=DiceRoll(4, 1),
        moves=[
            SingleCheckerMove(player=PlayerColor.WHITE, from_point=8, to_point=7),
            SingleCheckerMove(player=PlayerColor.WHITE, from_point=7, to_point=3),
        ],
    )
    equivalent_ranked_move = TurnMove(
        player=PlayerColor.WHITE,
        dice_roll=DiceRoll(4, 1),
        moves=[
            SingleCheckerMove(player=PlayerColor.WHITE, from_point=7, to_point=3),
            SingleCheckerMove(player=PlayerColor.WHITE, from_point=8, to_point=7),
        ],
    )

    best_move = TurnMove(
        player=PlayerColor.WHITE,
        dice_roll=DiceRoll(4, 1),
        moves=[
            SingleCheckerMove(player=PlayerColor.WHITE, from_point=8, to_point=4),
            SingleCheckerMove(player=PlayerColor.WHITE, from_point=7, to_point=6),
        ],
    )

    submitted_board = board.copy()
    for move in submitted_move.moves:
        submitted_board.apply_single_checker_move(move)

    best_board = board.copy()
    for move in best_move.moves:
        best_board.apply_single_checker_move(move)

    best_eval = EvaluationResult(
        equity=0.25,
        win_probability=0.6,
        gammon_win_probability=0.1,
        backgammon_win_probability=0.02,
        lose_probability=0.4,
        gammon_lose_probability=0.05,
        backgammon_lose_probability=0.01,
    )
    equivalent_eval = EvaluationResult(
        equity=0.11,
        win_probability=0.53,
        gammon_win_probability=0.07,
        backgammon_win_probability=0.01,
        lose_probability=0.47,
        gammon_lose_probability=0.06,
        backgammon_lose_probability=0.01,
    )

    def fake_rank_moves(*_args, **_kwargs):
        best_candidate = MoveCandidate(
            move=best_move,
            resulting_board=best_board,
            evaluation=best_eval,
            equity=best_eval.equity,
        )
        equivalent_candidate = MoveCandidate(
            move=equivalent_ranked_move,
            resulting_board=submitted_board,
            evaluation=equivalent_eval,
            equity=equivalent_eval.equity,
        )
        return MoveAnalysisResult(
            best_move=best_candidate,
            candidates=[best_candidate, equivalent_candidate],
        )

    def fail_if_fallback_eval_called(*_args, **_kwargs):
        raise AssertionError(
            "evaluate_position fallback should not be used when equivalent final board exists"
        )

    monkeypatch.setattr("backend.app.main.ENGINE.rank_moves", fake_rank_moves)
    monkeypatch.setattr("backend.app.main.ENGINE.evaluate_position", fail_if_fallback_eval_called)

    move_response = client.post(
        f"/games/{game_id}/move",
        json={
            "player": "WHITE",
            "dice_roll": {"die_1": 4, "die_2": 1},
            "moves": [
                {"from_point": 8, "to_point": 7},
                {"from_point": 7, "to_point": 3},
            ],
        },
    )
    assert move_response.status_code == 200

    post_move_analysis = move_response.json()["post_move_analysis"]
    assert post_move_analysis is not None
    # In a one-point match 53% wins is +0.06, even for an equivalent move order.
    assert abs(post_move_analysis["your_equity"] - 0.06) < 1e-9
    assert abs(post_move_analysis["equity_loss"] - 0.14) < 1e-9


def test_one_point_review_does_not_penalize_backgammon_instead_of_gammon() -> None:
    game_id = client.post("/games", json={"mode": "LOCAL", "match_length": 1}).json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]
    game.current_turn = PlayerColor.WHITE
    game.current_dice_roll = DiceRoll(5, 4)
    board = BoardState.empty()
    for point, count in {4: 2, 6: 5, 7: 1, 8: 2, 9: 1, 13: 1, 17: 2, 19: 1}.items():
        board.points[point - 1] = Point(owner=PlayerColor.WHITE, checker_count=count)
    board.points[23] = Point(owner=PlayerColor.BLACK, checker_count=1)
    board.borne_off_counts[PlayerColor.BLACK] = 14
    game.board_state = board

    # Black bears off on any roll. Clearing 19 would save a backgammon,
    # but all White plays have the same match result.
    hints = client.post(f"/games/{game_id}/analysis").json()
    assert len(hints["candidates"]) == 45
    assert all(c["equity"] == c["evaluation"]["equity"] == -1 for c in hints["candidates"])
    response = client.post(
        f"/games/{game_id}/move",
        json={
            "player": "WHITE",
            "dice_roll": {"die_1": 5, "die_2": 4},
            "moves": [{"from_point": 9, "to_point": 4}, {"from_point": 8, "to_point": 4}],
        },
    )
    assert response.status_code == 200
    result = response.json()
    feedback = result["post_move_analysis"]
    assert feedback["best_win_probability"] == feedback["your_win_probability"] == 0
    assert feedback["equity_loss"] == 0
    assert feedback["classification"] == "GOOD"
    assert feedback["explanation"] is None
    assert result["move_history"][-1]["analysis_result"] == feedback


def test_create_vs_computer_game_accepts_and_returns_difficulty() -> None:
    IN_MEMORY_GAMES.clear()

    create_response = client.post(
        "/games",
        json={"mode": "VS_COMPUTER", "computer_difficulty": "EXPERT"},
    )
    assert create_response.status_code == 201
    body = create_response.json()
    assert body["mode"] == "VS_COMPUTER"
    assert body["computer_difficulty"] == "EXPERT"


def test_create_vs_computer_game_defaults_to_beginner_difficulty() -> None:
    IN_MEMORY_GAMES.clear()

    create_response = client.post("/games", json={"mode": "VS_COMPUTER"})
    assert create_response.status_code == 201
    assert create_response.json()["computer_difficulty"] == "BEGINNER"


def test_create_non_vs_game_rejects_computer_difficulty() -> None:
    IN_MEMORY_GAMES.clear()

    create_response = client.post(
        "/games",
        json={"mode": "LOCAL", "computer_difficulty": "ADVANCED"},
    )
    assert create_response.status_code == 400
    assert (
        create_response.json()["detail"]
        == "computer_difficulty can only be provided for VS_COMPUTER mode."
    )


@pytest.mark.parametrize(
    ("length", "score", "cube", "rolled", "reason"),
    [
        (1, 0, 1, False, "one-point"),
        (5, 0, 1, True, "before rolling"),
        (5, 3, 2, False, "already wins"),
    ],
)
def test_cube_offer_enforces_displayed_block_reason(length, score, cube, rolled, reason):
    created = client.post("/games", json={"mode": "LOCAL", "match_length": length}).json()
    game = IN_MEMORY_GAMES[created["game_id"]]
    path = f"/games/{game.game_id}"
    game.current_turn = PlayerColor.WHITE
    game.score_white, game.cube_value = score, cube
    if cube > 1:
        game.cube_owner = PlayerColor.WHITE
    if not rolled:
        game.current_dice_roll = None
    before = client.get(path).json()
    assert before["is_crawford"] is False
    assert reason in before["cube_block_reason"]
    response = client.post(f"{path}/cube/offer", json={"player": "WHITE"})
    assert response.status_code == 400
    assert response.json()["detail"] == before["cube_block_reason"]
    assert client.get(path).json() == before


@pytest.fixture
def white_cube_turn(monkeypatch):
    """Start White's turn after the computer has played its opening 2-1."""
    dice = iter([1, 2, 3, 1, 6, 4])
    monkeypatch.setattr(main_module, "randint", lambda a, b: next(dice))
    monkeypatch.setattr(main_module, "monotonic", lambda: now)
    monkeypatch.setattr(main_module, "ENGINE", DummyEngine())
    monkeypatch.setattr(main_module, "COMPUTER_RANKING_ENGINE", DummyEngine())
    now = 0.0
    created = client.post("/games", json={
        "mode": "VS_COMPUTER", "match_length": 5, "computer_difficulty": "EXPERT",
    }).json()
    path = f"/games/{created['game_id']}"
    assert client.post(f"{path}/computer/step").json()["current_turn"] == "BLACK"
    now = 1.0
    assert client.post(f"{path}/computer/step").json()["current_turn"] == "WHITE"
    now = 2.0
    assert client.get(path).json()["cube_block_reason"] is None
    return path


def test_human_can_drop_computers_redouble_but_cannot_act_as_black(monkeypatch, white_cube_turn):
    path = white_cube_turn
    monkeypatch.setattr(main_module, "decide_cube", lambda game: "accept" if game.cube_offered_by else "offer")
    taken = client.post(f"{path}/cube/offer", json={"player": "WHITE"}).json()
    assert taken["cube_owner"] == "BLACK" and taken["cube_value"] == 2
    client.post(f"{path}/roll").raise_for_status()
    move = client.get(f"{path}/legal-moves").json()["moves"][0]
    client.post(f"{path}/move", json=move).raise_for_status()
    assert client.post(f"{path}/cube/offer", json={"player": "BLACK"}).status_code == 403
    offered = client.post(f"{path}/computer/step").json()
    assert offered["cube_offered_by"] == "BLACK" and offered["current_dice_roll"] is None
    pretend = client.post(f"{path}/cube/respond", json={"player": "BLACK", "action": "accept"})
    assert pretend.status_code == 403
    assert client.get(path).json() == offered
    drop = {"player": "WHITE", "action": "reject"}
    result = client.post(f"{path}/cube/respond", json=drop).json()
    assert result["score"] == {"WHITE": 0, "BLACK": 2}
    assert result["cube_value"] == 1 and result["cube_owner"] is None
    assert result["cube_offered_by"] is None
    assert result["current_dice_roll"] == {"die_1": 6, "die_2": 4}
    assert client.post(f"{path}/cube/respond", json=drop).status_code == 400


def test_cube_offer_vs_computer_auto_accepts_when_position_is_take(monkeypatch, white_cube_turn) -> None:
    def take(position):
        assert position.cube_offered_by == PlayerColor.WHITE
        return "accept"

    monkeypatch.setattr(main_module, "decide_cube", take)

    response = client.post(f"{white_cube_turn}/cube/offer", json={"player": "WHITE"})
    assert response.status_code == 200
    body = response.json()
    assert body["cube_offered_by"] is None
    assert body["cube_value"] == 2
    assert body["cube_owner"] == "BLACK"
    assert body["current_turn"] == "WHITE"
    assert body["current_dice_roll"] is None
    assert "own" in body["cube_block_reason"]
    assert client.post(f"{white_cube_turn}/cube/offer", json={"player": "WHITE"}).status_code == 400


def test_cube_offer_vs_computer_auto_rejects_when_position_is_pass(monkeypatch, white_cube_turn) -> None:
    def drop(position):
        assert position.cube_offered_by == PlayerColor.WHITE
        return "reject"

    monkeypatch.setattr(main_module, "decide_cube", drop)

    response = client.post(f"{white_cube_turn}/cube/offer", json={"player": "WHITE"})
    assert response.status_code == 200
    body = response.json()
    assert body["cube_offered_by"] is None
    assert body["cube_value"] == 1
    assert body["cube_owner"] is None
    assert body["score"] == {"WHITE": 1, "BLACK": 0}
    assert body["current_dice_roll"] is not None


def test_computer_cannot_accept_a_stale_offer_after_white_rolls(monkeypatch, white_cube_turn):
    def roll_before_evaluation_finishes(position):
        assert position.cube_offered_by == PlayerColor.WHITE
        client.post(f"{white_cube_turn}/roll").raise_for_status()
        return "accept"

    monkeypatch.setattr(main_module, "decide_cube", roll_before_evaluation_finishes)
    response = client.post(f"{white_cube_turn}/cube/offer", json={"player": "WHITE"})
    assert response.status_code == 409
    game = client.get(white_cube_turn).json()
    assert game["current_dice_roll"] == {"die_1": 3, "die_2": 1}
    assert game["cube_value"] == 1 and game["cube_owner"] is None
    assert game["cube_offered_by"] is None


@pytest.mark.parametrize(
    ("difficulty", "weights"),
    [
        (ComputerDifficulty.BEGINNER, (20, 20, 20, 20, 20)),
        (ComputerDifficulty.INTERMEDIATE, (50, 30, 20)),
        (ComputerDifficulty.ADVANCED, (80, 20)),
        (ComputerDifficulty.EXPERT, (100,)),
    ],
)
@pytest.mark.parametrize("available", [2, 7])
def test_computer_chooses_only_among_top_legal_plays(
    monkeypatch, difficulty, weights, available
) -> None:
    game = GameState.new_game(
        "difficulty", GameMode.VS_COMPUTER, PlayerColor.BLACK, difficulty, match_length=5
    )
    game.current_dice_roll = DiceRoll(3, 4)
    ranked = DummyEngine().rank_moves(game.board_state, game.current_dice_roll, game.current_turn)
    # Deliberately exclude the first engine result and reverse legal order.
    # A missing move must not use up a slot in the shortlist.
    playable = [c.move for c in ranked.candidates[1 : available + 1]]
    assert len(playable) == available

    def rank(**kwargs):
        assert kwargs["deduplicate_final_states"] is True
        assert kwargs["win_only"] is False
        return ranked

    def draw(options, *, weights, k):
        assert k == 1
        draws.append((options, weights))
        return [options[-1]]

    draws = []
    monkeypatch.setattr(main_module.COMPUTER_RANKING_ENGINE, "rank_moves", rank)
    monkeypatch.setattr(main_module, "choices", draw)
    chosen = main_module._choose_computer_turn(game, playable[::-1])
    expected = playable[:len(weights)]
    assert chosen == expected[-1]
    assert draws == ([(expected, weights[:available])] if len(expected) > 1 else [])


def test_beginner_picks_five_distinct_boards_on_doubles(monkeypatch) -> None:
    game = GameState.new_game("doubles", GameMode.VS_COMPUTER, PlayerColor.BLACK)
    game.current_dice_roll = DiceRoll(3, 3)
    monkeypatch.setattr(main_module, "COMPUTER_RANKING_ENGINE", DummyEngine())

    def draw(options, *, weights, k):
        outcomes = set()
        for turn in options:
            assert len(turn.moves) == 4
            board = game.board_state.copy()
            for step in turn.moves:
                board.apply_single_checker_move(step)
            outcomes.add(board.signature())
        assert len(options) == len(outcomes) == 5
        return [options[-1]]

    monkeypatch.setattr(main_module, "choices", draw)
    main_module._prepare_computer_pending_turn(game)
    assert game.pending_computer_turn is not None


def test_expert_uses_win_probability_in_deciding_game(monkeypatch) -> None:
    game = GameState.new_game(
        "deciding", GameMode.VS_COMPUTER, PlayerColor.BLACK, ComputerDifficulty.EXPERT
    )
    game.current_dice_roll = DiceRoll(3, 1)
    ranked = DummyEngine().rank_moves(game.board_state, game.current_dice_roll, game.current_turn)
    first, second = ranked.candidates[:2]
    first.evaluation.win_probability = 0.51
    second.evaluation.win_probability = 0.56

    def rank(**kwargs):
        assert kwargs["win_only"] is True
        return MoveAnalysisResult(best_move=first, candidates=[first, second])

    monkeypatch.setattr(main_module.COMPUTER_RANKING_ENGINE, "rank_moves", rank)
    chosen = main_module._choose_computer_turn(game, [first.move, second.move])
    assert chosen == second.move


def test_computer_can_play_when_ranking_is_empty(monkeypatch) -> None:
    game = GameState.new_game("fallback", GameMode.VS_COMPUTER, PlayerColor.BLACK)
    game.current_dice_roll = DiceRoll(6, 2)
    legal = game.board_state.generate_legal_turn_moves(game.current_turn, game.current_dice_roll)
    monkeypatch.setattr(
        main_module.COMPUTER_RANKING_ENGINE, "rank_moves",
        lambda **kwargs: MoveAnalysisResult(best_move=None, candidates=[]),
    )
    assert main_module._choose_computer_turn(game, legal) in legal


@pytest.mark.parametrize("blocked", [True, False])
def test_computer_does_not_randomize_a_forced_turn(monkeypatch, blocked) -> None:
    game = GameState.new_game("forced", GameMode.VS_COMPUTER, PlayerColor.BLACK)
    game.current_dice_roll = DiceRoll(2, 1)
    game.board_state = BoardState.empty()
    game.board_state.bar_counts[PlayerColor.BLACK] = 1
    game.board_state.points[0] = Point(PlayerColor.WHITE, 2)
    if blocked:
        game.board_state.points[1] = Point(PlayerColor.WHITE, 2)
    monkeypatch.setattr(main_module, "choices", lambda *a, **kw: pytest.fail("Forced draw"))
    main_module._prepare_computer_pending_turn(game)
    assert game.pending_computer_turn is not None
    assert len(game.pending_computer_turn.moves) == (0 if blocked else 2)


def test_create_join_lobby_creates_online_game_and_assigns_colors() -> None:
    create_lobby_response = client.post("/lobbies")
    assert create_lobby_response.status_code == 201
    created = create_lobby_response.json()
    lobby_code = created["lobby_code"]
    white_player_id = created["player_id"]
    assert created["player_color"] == "WHITE"
    assert created["status"] == "WAITING_FOR_OPPONENT"

    status_response = client.get(f"/lobbies/{lobby_code}")
    assert status_response.status_code == 200
    assert status_response.json()["status"] == "WAITING_FOR_OPPONENT"

    join_response = client.post(f"/lobbies/{lobby_code}/join", json={})
    assert join_response.status_code == 200
    joined = join_response.json()
    assert joined["player_color"] == "BLACK"
    assert joined["status"] == "JOINED"
    game_id = joined["game_id"]

    host_join_response = client.post(
        f"/lobbies/{lobby_code}/join", json={"player_id": white_player_id}
    )
    assert host_join_response.status_code == 200
    host_joined = host_join_response.json()
    assert host_joined["game_id"] == game_id
    assert host_joined["player_color"] == "WHITE"

    assert game_id in IN_MEMORY_GAMES
    assert game_id in ONLINE_GAME_SESSIONS
    assert IN_MEMORY_GAMES[game_id].mode == GameMode.ONLINE_MULTIPLAYER


def test_online_roll_enforces_player_identity_and_turn(monkeypatch) -> None:
    create_lobby_response = client.post("/lobbies")
    lobby_code = create_lobby_response.json()["lobby_code"]
    white_player_id = create_lobby_response.json()["player_id"]

    join_response = client.post(f"/lobbies/{lobby_code}/join", json={})
    assert join_response.status_code == 200
    black_player_id = join_response.json()["player_id"]
    game_id = join_response.json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]
    game.current_turn = PlayerColor.WHITE
    game.current_dice_roll = None

    missing_player_id_roll = client.post(f"/games/{game_id}/roll")
    assert missing_player_id_roll.status_code == 400
    assert "player_id is required" in missing_player_id_roll.json()["detail"]

    wrong_turn_roll = client.post(f"/games/{game_id}/roll", params={"player_id": black_player_id})
    assert wrong_turn_roll.status_code == 403
    assert "currently WHITE's turn" in wrong_turn_roll.json()["detail"]

    dice_sequence = _dice_sequence(2, 5)
    monkeypatch.setattr("backend.app.main.randint", lambda _a, _b: next(dice_sequence))

    valid_roll = client.post(f"/games/{game_id}/roll", params={"player_id": white_player_id})
    assert valid_roll.status_code == 200
    assert valid_roll.json()["dice_roll"] == {"die_1": 2, "die_2": 5}


def test_websocket_endpoint_pushes_game_state_updates(monkeypatch) -> None:
    create_response = client.post("/games", json={"mode": "LOCAL"})
    assert create_response.status_code == 201
    game_id = create_response.json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]
    game.current_dice_roll = None

    with client.websocket_connect(f"/ws/games/{game_id}") as websocket:
        initial = websocket.receive_json()
        assert initial["type"] == "game_state"
        assert initial["game"]["game_id"] == game_id

        dice_sequence = _dice_sequence(4, 6)
        monkeypatch.setattr("backend.app.main.randint", lambda _a, _b: next(dice_sequence))
        roll_response = client.post(f"/games/{game_id}/roll")
        assert roll_response.status_code == 200

        pushed = websocket.receive_json()
        assert pushed["type"] == "game_state"
        assert pushed["game"]["current_dice_roll"] == {"die_1": 4, "die_2": 6}


def test_post_game_review_is_returned_when_game_ends() -> None:
    create_response = client.post("/games", json={"mode": "LOCAL"})
    assert create_response.status_code == 201
    game_id = create_response.json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]

    game.board_state = BoardState.empty()
    game.board_state.borne_off_counts[PlayerColor.WHITE] = 14
    game.board_state.points[0] = Point(owner=PlayerColor.WHITE, checker_count=1)  # point 1
    game.current_turn = PlayerColor.WHITE
    game.current_dice_roll = DiceRoll(die_1=1, die_2=1)

    move_response = client.post(
        f"/games/{game_id}/move",
        json={
            "player": "WHITE",
            "dice_roll": {"die_1": 1, "die_2": 1},
            "moves": [{"from_point": 1, "to_borne_off": True}],
        },
    )
    assert move_response.status_code == 200
    body = move_response.json()
    assert body["winner"] == "WHITE"
    assert body["post_game_review"] is not None
    review = body["post_game_review"]
    assert review["total_moves"] >= 1
    assert "good_moves" in review
    assert "inaccuracies" in review
    assert "errors" in review
    assert "blunders" in review
    assert "total_equity_lost" in review
    assert "average_equity_loss" in review


def test_online_cube_requires_the_right_participant() -> None:
    host = client.post("/lobbies", json={"match_length": 3}).json()
    guest = client.post(f"/lobbies/{host['lobby_code']}/join", json={}).json()
    game = IN_MEMORY_GAMES[guest["game_id"]]
    game.current_turn = PlayerColor.WHITE
    game.current_dice_roll = None
    route = f"/games/{game.game_id}/cube"
    white = {"player_id": host["player_id"]}
    black = {"player_id": guest["player_id"]}
    offer = {"player": "WHITE"}
    accept = {"player": "BLACK", "action": "accept"}

    assert client.post(f"{route}/offer", json=offer).status_code == 400
    assert client.post(f"{route}/offer", json=offer, params=black).status_code == 403
    assert client.post(f"{route}/offer", json=offer, params=white).status_code == 200
    assert client.post(f"{route}/respond", json=accept, params=white).status_code == 403
    response = client.post(f"{route}/respond", json=accept, params=black)
    assert response.status_code == 200
    assert response.json()["cube_owner"] == "BLACK"
    assert response.json()["cube_value"] == 2


def test_compact_legal_moves_preserve_orders_bar_and_bear_off() -> None:
    game_id = client.post("/games", json={"mode": "LOCAL"}).json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]
    game.current_turn = PlayerColor.WHITE
    path = f"/games/{game_id}/legal-moves"

    def compare() -> list:
        full = client.get(path)
        compact = client.get(path, params={"compact": True})
        sequences = compact.json()["sequences"]
        assert sequences == [
            [[step["from_point"], step["to_point"]] for step in turn["moves"]]
            for turn in full.json()["moves"]
        ]
        assert len(compact.content) < len(full.content)
        return sequences

    game.current_dice_roll = DiceRoll(2, 2)
    assert len(compare()) > 75
    game.board_state = BoardState.empty()
    game.board_state.bar_counts[PlayerColor.WHITE] = 1
    game.current_dice_roll = DiceRoll(1, 2)
    assert compare()[0][0][0] is None
    game.board_state = BoardState.empty()
    game.board_state.points[0] = Point(owner=PlayerColor.WHITE, checker_count=1)
    assert compare() == [[[1, None]]]


def test_stale_analysis_cannot_commit_after_turn_changes(monkeypatch) -> None:
    game_id = client.post("/games", json={"mode": "LOCAL"}).json()["game_id"]
    game = IN_MEMORY_GAMES[game_id]
    play = client.get(f"/games/{game_id}/legal-moves").json()["moves"][0]
    before = game.board_state.signature()

    def invalidate_roll(**kwargs):
        game.current_dice_roll = None

    monkeypatch.setattr(main_module, "_build_post_move_analysis", invalidate_roll)
    assert client.post(f"/games/{game_id}/move", json=play).status_code == 409
    assert game.board_state.signature() == before
    assert not game.turn_history
