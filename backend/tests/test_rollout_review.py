"""Only the immutable end-of-match history may start rollout jobs."""

from datetime import UTC, datetime
from itertools import cycle
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from backend.app import main
from backend.app.domain import BoardState, DiceRoll, GameMode, GameState, PlayerColor, Point
from backend.app.engine import DummyEngine
from backend.app.snapshots import SnapshotStore


client = TestClient(main.app)
WHITE, BLACK = PlayerColor.WHITE, PlayerColor.BLACK


@pytest.fixture
def jobs(monkeypatch, tmp_path):
    for key in ("IN_MEMORY_GAMES", "GAME_MOVE_HISTORY", "ONLINE_GAME_SESSIONS", "ONLINE_LOBBIES"):
        monkeypatch.setattr(main, key, {})
    monkeypatch.setattr(main, "SNAPSHOTS", SnapshotStore(tmp_path / "matches.db"))
    monkeypatch.setattr(main, "ENGINE", DummyEngine())
    rolls = cycle([2, 1])
    monkeypatch.setattr(main, "randint", lambda *_: next(rolls))
    queue = Mock(spec=main.RolloutJobs)
    queue.status.return_value = {"turns": []}
    monkeypatch.setattr(main.app.state, "rollouts", queue)
    return queue


def create(length=1):
    data = client.post("/games", json={"mode": "LOCAL", "match_length": length}).raise_for_status().json()
    game = main.IN_MEMORY_GAMES[data["game_id"]]
    return game, f"/games/{game.game_id}"


def play(path, moves=((24, 23), (23, 21))):
    return client.post(f"{path}/move", json={
        "player": "WHITE", "dice_roll": {"die_1": 2, "die_2": 1},
        "moves": [{"from_point": a, "to_point": b, "to_borne_off": b is None} for a, b in moves],
    }).raise_for_status().json()


def resign(path):
    offer = {"player": "BLACK", "multiplier": 1, "game_number": 1, "turn_index": 1}
    client.post(f"{path}/resign/offer", json=offer).raise_for_status()
    return client.post(f"{path}/resign/respond", json={
        **offer, "player": "WHITE", "accept": True,
    }).raise_for_status().json()


def test_winning_move_queues_the_original_position_without_waiting_for_results(jobs):
    game, path = create(3)
    game.score_white = 2
    board = game.board_state = BoardState.empty()
    board.points[0], board.points[1], board.points[23] = Point(WHITE, 1), Point(WHITE, 1), Point(BLACK, 1)
    board.borne_off_counts = {WHITE: 13, BLACK: 14}
    end = play(path, [(2, None), (1, None)])
    assert end["winner"] == "WHITE"
    jobs.status.assert_not_called()
    hint = end["move_history"][0]["analysis_result"]["best_move"]["moves"]
    jobs.enqueue.assert_called_once_with(game.game_id, {0: {
        "board": end["move_history"][0]["board_before"],
        "player": "WHITE", "dice": [2, 1], "played": [[2, None], [1, None]],
        "hint": [[step["from_point"], step["to_point"]] for step in hint],
        "context": [1, 3, 1],
    }})
    jobs.status.return_value = {"turns": [{"index": 0, "state": "queued", "full": False, "result": None}]}
    assert client.get(f"{path}/rollouts").json() == jobs.status.return_value
    jobs.status.assert_called_once_with(game.game_id)


def test_no_rollout_during_play_between_games_or_with_a_partial_history(jobs):
    game, path = create(3)
    play(path)
    assert client.get(f"{path}/rollouts").status_code == 409
    assert client.post(f"{path}/rollouts/0").status_code == 409
    after = resign(path)
    assert after["score"]["WHITE"] == 1 and after["winner"] is None
    assert client.get(f"{path}/rollouts").status_code == 409
    game.winner = WHITE
    main.GAME_MOVE_HISTORY[game.game_id].clear()
    assert client.get(f"{path}/rollouts").status_code == 409
    assert client.post(f"{path}/rollouts/0").status_code == 409
    jobs.enqueue.assert_not_called()
    jobs.status.assert_not_called()


@pytest.mark.parametrize("forced", [True, False], ids=["one-outcome", "pass"])
def test_forced_turns_cannot_be_scheduled_or_requested(jobs, forced):
    game, path = create()
    board = game.board_state = BoardState.empty()
    board.borne_off_counts[WHITE] = 14
    if forced:
        board.points[0], board.points[23] = Point(WHITE, 1), Point(BLACK, 15)
        end = play(path, [(1, None)])
    else:
        board.bar_counts[WHITE] = 1
        board.points[23], board.points[22] = Point(BLACK, 2), Point(BLACK, 13)
        play(path, [])
        end = resign(path)
    assert end["winner"] == "WHITE"
    assert client.post(f"{path}/rollouts/0").status_code == 409
    jobs.enqueue.assert_not_called()


@pytest.mark.parametrize("length", [1, 3])
def test_resignation_and_legacy_turns_never_use_the_final_score(jobs, length):
    game, path = create(length)
    game.score_white = length - 1
    play(path)
    main.GAME_MOVE_HISTORY[game.game_id][0].match_context = None
    jobs.enqueue.assert_not_called()
    assert resign(path)["winner"] == "WHITE"
    assert client.post(f"{path}/rollouts/-1").status_code == 404
    assert client.post(f"{path}/rollouts/1").status_code == 404
    if length > 1:
        assert client.post(f"{path}/rollouts/0").status_code == 409
        jobs.enqueue.assert_not_called()
    else:
        jobs.enqueue.assert_called_once()
        payload = jobs.enqueue.call_args.args[1]
        assert payload[0]["context"] == [1, 1, 1]
        jobs.status.return_value = {"turns": [{"index": 0, "state": "queued", "full": True, "result": None}]}
        response = client.post(f"{path}/rollouts/0")
        assert response.status_code == 202 and response.json() == jobs.status.return_value
        jobs.enqueue.assert_called_with(game.game_id, payload, full=True)


def entry(player, loss):
    board, dice = BoardState.initial(), DiceRoll(2, 1)
    plays = board.generate_legal_turn_moves(player, dice)
    after = board.copy()
    for move in plays[0].moves:
        after.apply_single_checker_move(move)
    grade = main.PostMoveAnalysisResponse(
        best_move=main._serialize_turn_move(plays[1]), your_move=main._serialize_turn_move(plays[0]),
        best_equity=.5, your_equity=.5 - loss, equity_loss=loss,
        classification=main._classify_equity_loss(loss), choice_count=len(plays),
    )
    return main.TurnHistoryEntry(
        player, dice, plays[0], board, after, grade, datetime.now(UTC),
        match_context=(4, 3, 2) if player == WHITE else (3, 4, 2),
    )


def test_automatic_review_reserves_close_good_choices_and_manual_can_review_computer(jobs):
    game = GameState.new_game("finished", GameMode.VS_COMPUTER, match_length=5)
    history = [entry(WHITE, loss) for loss in [.12, .01, .16, .09, .14, .019, .001]]
    history.append(entry(BLACK, .3))
    game.turn_history = [turn.move_played for turn in history]
    game.winner, game.score_white = WHITE, 5
    main.IN_MEMORY_GAMES[game.game_id] = game
    main.GAME_MOVE_HISTORY[game.game_id] = history
    main._save_game(game)
    jobs.enqueue.assert_called_once()
    selected = jobs.enqueue.call_args.args[1]
    assert set(selected) == {0, 2, 4, 1, 5}
    assert all(payload["player"] == "WHITE" for payload in selected.values())
    assert client.post("/games/finished/rollouts/7").status_code == 202
    assert jobs.enqueue.call_args.kwargs == {"full": True}
    manual = jobs.enqueue.call_args.args[1]
    assert set(manual) == {7}
    assert manual[7]["player"] == "BLACK" and manual[7]["context"] == [3, 4, 2]


def test_queue_failure_never_loses_the_completed_snapshot_and_manual_saturation_is_retryable(jobs):
    game, path = create()
    play(path)
    jobs.enqueue.side_effect = OSError("analysis storage unavailable")
    end = resign(path)
    jobs.enqueue.assert_called_once()
    main.IN_MEMORY_GAMES.clear()
    main.GAME_MOVE_HISTORY.clear()
    restored = client.get(path).raise_for_status().json()
    assert restored["winner"] == "WHITE"
    assert restored["move_history"] == end["move_history"]
    jobs.enqueue.side_effect = main.RolloutQueueFull()
    assert client.post(f"{path}/rollouts/0").status_code == 429
    jobs.enqueue.side_effect = None
    assert client.post(f"{path}/rollouts/0").status_code == 202
    assert jobs.enqueue.call_args.args[0] == game.game_id


@pytest.mark.parametrize("startup", ["enabled", "no-native", "failed"])
def test_lifespan_owns_worker_and_degrades_without_blocking_matches(jobs, monkeypatch, startup):
    monkeypatch.setattr(main.GnuBgEngine, "is_available", staticmethod(lambda: startup != "no-native"))
    configured = Mock(return_value=jobs)
    monkeypatch.setattr(main.RolloutJobs, "configured", configured)
    if startup == "failed":
        jobs.start.side_effect = OSError("worker unavailable")
    with TestClient(main.app) as server:
        if startup == "enabled":
            jobs.start.assert_called_once()
            assert server.app.state.rollouts is jobs
        else:
            assert server.app.state.rollouts is None
            if startup == "no-native":
                configured.assert_not_called()
            _, path = create()
            play(path)
            assert resign(path)["winner"] == "WHITE"
            assert server.get(f"{path}/rollouts").status_code == 503
            assert server.post(f"{path}/rollouts/0").status_code == 503
            jobs.enqueue.assert_not_called()
    assert main.app.state.rollouts is None
    assert jobs.stop.call_count == (1 if startup == "enabled" else 0)
