"""Run the standalone verifier from outside the repo without site packages."""

import json
import subprocess
import sys
from pathlib import Path

import pytest


SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "verify_dice.py"
COMMITMENT = "630dcd2966c4336691125448bbb25b4ff412a49c732db2c8abc1b8581bd710dd"


@pytest.fixture
def receipt():
    # Same fixed vector as the browser. Turn 1 skips two ties, then Black starts.
    start = {"commitment": COMMITMENT, "client_seed": "11" * 32}
    return {
        "game_id": "example",
        "start": start,
        "proof": {**start, "version": 1, "server_seed": bytes(range(32)).hex(), "openings": [0, 4]},
        "rolls": [
            {"player": player, "opening": opening, "dice_roll": {"die_1": a, "die_2": b}}
            for player, opening, a, b in [
                ("BLACK", True, 4, 3), ("WHITE", False, 5, 3), ("BLACK", False, 5, 5),
                ("WHITE", False, 3, 5), ("WHITE", True, 6, 5),
            ]
        ],
    }


def run_check(tmp_path, receipt, *args):
    path = tmp_path / "match.json"
    path.write_text(json.dumps(receipt), encoding="utf-8")
    return subprocess.run(
        [sys.executable, "-IS", str(SCRIPT), str(path), *args],
        cwd=tmp_path, capture_output=True, text=True, timeout=10,
    )


def test_offline_check_distinguishes_a_separately_saved_commitment(tmp_path, receipt):
    local = run_check(tmp_path, receipt)
    assert local.returncode == 0 and "Internal consistency only" in local.stdout
    pinned = run_check(tmp_path, receipt, "--commitment", COMMITMENT)
    assert pinned.returncode == 0 and "All 5 recorded rolls" in pinned.stdout
    wrong = run_check(tmp_path, receipt, "--commitment", "00" * 32)
    assert wrong.returncode == 1 and "saved commitment" in wrong.stderr


def test_online_receipt_skips_rejected_byte_and_keeps_normal_doubles(tmp_path, receipt):
    receipt["start"]["client_seed"] = receipt["proof"]["client_seed"] = "11" * 32 + ":" + "22" * 32
    receipt["proof"]["openings"] = [0]
    pairs = [(5, 2), (2, 1), (5, 3), (3, 4), (5, 2), (2, 5), (4, 4), (6, 1), (1, 3), (5, 5)]
    receipt["rolls"] = [
        {"player": "WHITE" if i % 2 else "BLACK", "opening": i == 0, "dice_roll": {"die_1": a, "die_2": b}}
        for i, (a, b) in enumerate(pairs)
    ]
    assert run_check(tmp_path, receipt).returncode == 0


@pytest.mark.parametrize("path,value,reason", [
    (("start", "client_seed"), "22" * 32, "client seed"),
    (("start", "commitment"), "00" * 32, "commitment"),
    (("proof", "server_seed"), None, "server seed"),
    (("proof", "openings"), [0, 4, 4], "opening"),
    (("rolls", 4, "opening"), False, "Turn 5"),
    (("rolls", 0, "player"), "WHITE", "Turn 1"),
    (("rolls", 2, "dice_roll", "die_2"), 6, "Turn 3"),
])
def test_receipt_tampering_fails_with_reason(tmp_path, receipt, path, value, reason):
    obj = receipt
    for key in path[:-1]:
        obj = obj[key]
    obj[path[-1]] = value
    result = run_check(tmp_path, receipt)
    assert result.returncode == 1 and reason in result.stderr
