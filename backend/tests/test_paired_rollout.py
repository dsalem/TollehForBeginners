from dataclasses import asdict
from importlib.util import find_spec
import json
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace

import pytest

from backend.app import paired_rollout as rollout
from backend.app.domain import BoardState, PlayerColor, Point


WHITE, BLACK = PlayerColor.WHITE, PlayerColor.BLACK
GAME = ([1.0] * 3, [0.0] * 3)
native = pytest.mark.skipif(find_spec("gnubg_nn") is None, reason="Optional GNU library unavailable")


def position(board=None, **changes):
    return {
        "board": asdict(board or BoardState.initial()), "player": "WHITE", "dice": [3, 1],
        "played": [[24, 21], [21, 20]], "hint": [[8, 5], [6, 5]],
        "context": [1, 1, 1], "seed": 1234567, "trials": 36, "depth": 3, **changes,
    }


def run_worker(request, docker=False):
    root = Path(__file__).resolve().parents[2]
    name = "app.paired_rollout" if docker else "backend.app.paired_rollout"
    result = subprocess.run(
        [sys.executable, "-B", "-m", name], cwd=root / "backend" if docker else root,
        input=json.dumps(request), text=True, capture_output=True, timeout=30,
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_same_result_once_and_prefer_played_order_even_from_the_bar():
    board = BoardState.empty()
    board.bar_counts[WHITE] = 1
    board.points[5], board.points[0] = Point(WHITE, 14), Point(BLACK, 15)
    request = rollout.Position(**position(
        board, played=[[None, 24], [24, 21]], hint=[[None, 22], [22, 21]],
    ))
    options, played, hint = rollout._positions(request)
    assert len(options) == 3
    assert hint == played
    assert options[played] == request.played
    assert sum(played[0]) == 15 and played[0][24] == 0


def test_forced_pass_and_multiple_orders_to_one_forced_result():
    board = BoardState.empty()
    board.bar_counts[BLACK] = 1
    board.borne_off_counts.update({BLACK: 14, WHITE: 11})
    board.points[0], board.points[2] = Point(WHITE, 2), Point(WHITE, 2)
    request = position(board, player="BLACK", played=[], hint=None)
    assert rollout.analyze(rollout.Position(**request)) == {"forced": True}
    board = BoardState.empty()
    board.bar_counts[WHITE], board.borne_off_counts[WHITE] = 2, 13
    board.points[0] = Point(BLACK, 15)
    request = position(board, played=[[None, 22], [None, 24]], hint=[[None, 24], [None, 22]])
    assert rollout.analyze(rollout.Position(**request)) == {"forced": True}


@pytest.mark.parametrize("change", [
    {"played": [[8, 5]]}, {"hint": [[24, 23], [23, 19]]}, {"context": [0, 2, 1]},
    {"context": [1, 1, 3]}, {"trials": 1297}, {"depth": 9}, {"trials": 1},
])
def test_reject_bad_turn_or_worker_limits(change):
    with pytest.raises(ValueError):
        rollout.analyze(rollout.Position(**position(**change)))


def test_invalid_native_probabilities_are_never_scored():
    for invalid in [(float("nan"), 0, 0, 0, 0), (0.2, 0.4, 0, 0, 0), (1, 0, 0, 0, 0.01)]:
        with pytest.raises(ValueError):
            rollout._chance(SimpleNamespace(probabilities=lambda *_: invalid), ((2,), (2,)), GAME)


def test_terminal_single_gammon_and_backgammon_use_original_movers_payoffs():
    values = ([0.7, 0.9, 1], [0.3, 0.1, 0])
    for row, expected in [((14,), 0.7), ((15,), 0.9), ((14,) + (0,) * 23 + (1,), 1)]:
        assert rollout._chance(None, ((0,) * 25, row), values[::-1]) == expected
        assert rollout._chance(None, (row, (1,) + (0,) * 24), values) == expected


def test_common_dice_and_passes_swap_the_player_on_roll():
    calls = []

    def moves(rows, high, low):
        calls.append((rows, high, low))
        return []

    fake = SimpleNamespace(moves=moves, probabilities=lambda *_: (0.7, 0, 0, 0, 0))
    a, b = ((1,), (2,)), ((3,), (4,))
    request = rollout.Position(**position(trials=2, depth=2))
    samples = rollout._simulate(fake, [a, b], GAME, request)
    # After two passes the opponent is still on roll with 70% chance.
    assert samples[0] == pytest.approx([0.3, 0.3])
    assert samples[1] == samples[0]
    assert [c[0] for c in calls[:4]] == [a, a[::-1], b, b[::-1]]
    assert [c[1:] for c in calls[:2]] == [c[1:] for c in calls[2:4]]


def test_both_players_optimize_their_own_chance():
    fake = SimpleNamespace(
        moves=lambda *_: [1, 2],
        board_from_position_key=lambda key: ((3,), (key,)),
        probabilities=lambda rows, _: (0.3 * rows[0][0], 0, 0, 0, 0),
    )
    for depth, expected in [(1, 0.3), (2, 0.7)]:
        request = rollout.Position(**position(trials=2, depth=depth))
        samples = rollout._simulate(fake, [((1,), (2,))], GAME, request)
        assert samples[0] == pytest.approx([expected, expected])


def test_paired_margin_depends_on_differences_not_separate_variances():
    best, worse, close = rollout._compare([
        [1, 0.25, 1, 0.25], [0.75, 0, 0.75, 0], [0.25, 0.75, 0.25, 0.75],
    ])
    assert best["close"] and best["loss"] == best["margin"] == 0
    assert not worse["close"] and worse["margin"] == 0 and worse["loss"] == 0.25
    assert close["close"] and close["margin"] > close["loss"] > 0


@pytest.mark.parametrize("trials,shortlist", [(216, 2), (1296, 3)])
def test_play_and_hint_outside_shortlist_are_simulated_too(monkeypatch, trials, shortlist):
    request = rollout.Position(**position(trials=trials))
    choices, _, _ = rollout._positions(request)
    request.played, request.hint = list(choices.values())[-2:]
    # All static scores tie at 0.5. Simulation must replace them for every play.
    fake = SimpleNamespace(probabilities=lambda *_: (0.5, 0, 0, 0, 0))
    monkeypatch.setitem(sys.modules, "gnubg_nn", fake)
    monkeypatch.setattr(rollout.native_luck, "gnubg_nn", fake, raising=False)
    monkeypatch.setattr(rollout, "_simulate", lambda _, starts, *args: [[0.25] * trials for _ in starts])
    options = rollout.analyze(request)["candidates"]
    assert len(options) == shortlist + 2
    assert all(c["chance"] == 0.25 and c["close"] for c in options)
    assert [c["moves"] for c in options if c["played"]] == [request.played]
    assert [c["moves"] for c in options if c["hint"]] == [request.hint]


@native
def test_native_opening_stays_plausible_and_includes_played_and_hint():
    result = run_worker(position(trials=72, depth=4))
    assert (result["basis"], result["trials"], result["depth"]) == ("game", 72, 4)
    options = result["candidates"]
    assert len(options) >= 2 and options == sorted(options, key=lambda c: -c["chance"])
    assert options[0]["hint"] and options[0]["close"] and options[0]["loss"] == 0
    assert 0.4 < options[0]["chance"] < 0.7
    played, = [c for c in options if c["played"]]
    assert played["moves"] == [[24, 21], [21, 20]]
    assert 0 < played["loss"] < 0.25


@native
def test_native_flipped_board_and_docker_import_are_equivalent():
    white = run_worker(position(played=[[6, 5], [8, 5]]))
    black = run_worker(position(
        player="BLACK", played=[[19, 20], [17, 20]], hint=[[17, 20], [19, 20]],
    ), docker=True)
    for result in (white, black):
        assert len(result["candidates"]) == 2
        assert sum(c["hint"] and c["played"] for c in result["candidates"]) == 1
    assert [c["chance"] for c in white["candidates"]] == pytest.approx(
        [c["chance"] for c in black["candidates"]]
    )


@native
@pytest.mark.parametrize("cube,basis,win", [(1, "match", 0.685), (2, "game", 1.0)])
def test_native_historical_score_cube_and_missed_last_checker(cube, basis, win):
    board = BoardState.empty()
    board.points[5], board.points[2], board.points[23] = Point(WHITE, 1), Point(WHITE, 1), Point(BLACK, 1)
    board.borne_off_counts.update({WHITE: 13, BLACK: 14})
    result = run_worker(position(
        board, dice=[6, 3], context=[2, 2, cube],
        played=[[6, 3], [3, None]], hint=[[6, None], [3, None]],
    ))
    assert result["basis"] == basis
    best, played = result["candidates"]
    assert best["hint"] and best["chance"] == pytest.approx(win, abs=0.002)
    assert played["played"] and played["chance"] == pytest.approx(1 - win, abs=0.002)
    assert played["margin"] == 0 and not played["close"]
