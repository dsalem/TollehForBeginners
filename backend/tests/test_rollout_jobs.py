import sqlite3
import subprocess
import sys
import threading
from time import monotonic, sleep

from pydantic import TypeAdapter
import pytest

from backend.app import rollout_jobs
from backend.app.domain import BoardState, PlayerColor, Point
from backend.app.rollout_jobs import RolloutJobs, RolloutQueueFull


@pytest.fixture
def queue(tmp_path):
    worker = RolloutJobs(tmp_path / "jobs.db")
    try:
        yield worker
    finally:
        worker.stop()


def wait_for(queue, states, game="g"):
    deadline = monotonic() + 8
    while True:
        turns = queue.status(game)["turns"]
        if [t["state"] for t in turns] == states:
            return turns
        assert monotonic() < deadline, turns
        sleep(0.02)


def estimate(payload):
    return {
        "trials": payload["trials"], "depth": payload["depth"], "basis": "game",
        "candidates": [
            {"played": True, "hint": True, "moves": [[8, 5], [6, 5]],
             "chance": .55, "loss": 0, "close": True, "margin": 0},
            {"played": False, "hint": False, "moves": [[13, 10], [24, 23]],
             "chance": .50, "loss": .05, "close": False, "margin": .01},
        ],
    }


def test_path_precedence(tmp_path, monkeypatch):
    monkeypatch.delenv("TOLLEH_DATA_DIR", raising=False)
    monkeypatch.delenv("RAILWAY_VOLUME_MOUNT_PATH", raising=False)
    monkeypatch.setattr(rollout_jobs.stats_db, "_DB_PATH", tmp_path / "stats.db")
    assert RolloutJobs.configured().path == tmp_path / "rollouts.db"
    monkeypatch.setenv("RAILWAY_VOLUME_MOUNT_PATH", str(tmp_path / "volume"))
    assert RolloutJobs.configured().path == tmp_path / "volume" / "rollouts.db"
    monkeypatch.setenv("TOLLEH_DATA_DIR", str(tmp_path / "data"))
    assert RolloutJobs.configured().path == tmp_path / "data" / "rollouts.db"


def test_priority_resume_and_upgrade(queue, monkeypatch):
    calls = []

    def run(payload, timeout):
        calls.append(payload)
        return estimate(payload)

    monkeypatch.setattr(queue, "_run", run)
    queue.enqueue("g", {1: {"id": 1}, 2: {"id": 2}})
    # Crash after claiming, before writing the estimate.
    assert queue._claim()[1] == 1
    queue.enqueue("g", {2: {"id": 2}}, full=True)
    queue.enqueue("g", {1: {}, 2: {}})
    queue.start()
    queue.start()
    before = wait_for(queue, ["done", "done"])
    queue.stop()
    assert [(c["id"], c["trials"], c["depth"]) for c in calls] == [(2, 1296, 8), (1, 216, 6)]
    assert before[0]["full"] is False and before[1]["full"] is True
    assert RolloutJobs(queue.path).status("g")["turns"] == before
    queue.enqueue("g", {1: {}, 2: {}})
    assert queue.status("g")["turns"] == before
    queue.enqueue("g", {1: {"id": 1}, 2: {}}, full=True)
    during = wait_for(queue, ["queued", "done"])
    assert during[0]["result"] == before[0]["result"]
    queue.start()
    after = wait_for(queue, ["done", "done"])
    assert all(t["full"] and t["result"]["trials"] == 1296 for t in after)
    assert len(calls) == 3
    assert calls[1]["seed"] == calls[2]["seed"] != calls[0]["seed"]


def test_upgrade_during_active_job_does_not_publish_stale_result(queue, monkeypatch):
    calls = []
    started = threading.Event()
    release = threading.Event()

    def run(payload, timeout):
        calls.append(payload["trials"])
        started.set()
        assert release.wait(5)
        return estimate(payload)

    monkeypatch.setattr(queue, "_run", run)
    queue.start()
    queue.enqueue("g", {0: {}})
    assert started.wait(5)
    queue.enqueue("g", {0: {}})
    wait_for(queue, ["running"])
    queue.enqueue("g", {0: {}}, full=True)
    queue.enqueue("g", {0: {}})
    assert wait_for(queue, ["queued"])[0]["full"]
    release.set()
    turn = wait_for(queue, ["done"])[0]
    assert turn["result"]["trials"] == 1296
    assert calls == [216, 1296]


def test_worker_isolates_failures_and_only_manual_requests_retry(queue, monkeypatch):
    replies = iter([ValueError("invalid position"), {}, {"forced": True}, None])

    def run(payload, timeout):
        reply = next(replies)
        if isinstance(reply, Exception):
            raise reply
        return estimate(payload) if reply is None else reply

    monkeypatch.setattr(queue, "_run", run)
    queue.enqueue("g", {0: {}, 1: {}})
    queue.enqueue("g", {2: {}}, full=True)
    queue.start()
    before = wait_for(queue, ["failed", "forced", "failed"])
    queue.enqueue("g", {0: {}, 1: {}, 2: {}})
    assert queue.status("g")["turns"] == before
    queue.enqueue("g", {1: {}, 2: {}}, full=True)
    after = wait_for(queue, ["failed", "forced", "done"])
    assert after[1] == before[1]
    assert after[2]["full"] and after[2]["result"]["trials"] == 1296


def test_expiration_and_manual_capacity_reservation(queue, monkeypatch):
    monkeypatch.setattr(queue, "MAX_PENDING", 3)
    monkeypatch.setattr(queue, "RESERVED_FULL", 1)
    monkeypatch.setattr(rollout_jobs, "time", lambda: 100)
    queue.enqueue("g", {0: {}, 1: {}, 2: {}})
    wait_for(queue, ["queued", "queued"])
    queue.enqueue("g", {2: {}}, full=True)
    with pytest.raises(RolloutQueueFull):
        queue.enqueue("other", {1: {}}, full=True)
    monkeypatch.setattr(rollout_jobs, "time", lambda: 200)
    queue.enqueue("g", {1: {}}, full=True)  # upgrades do not take new slots
    assert wait_for(queue, ["queued"] * 3)[1]["full"]
    monkeypatch.setattr(rollout_jobs, "time", lambda: 101 + queue.RETENTION_SECONDS)
    assert queue.status("g") == {"turns": []}
    queue.enqueue("other", {3: {}})
    assert queue.status("other")["turns"][0]["index"] == 3
    with sqlite3.connect(queue.path) as db:
        assert db.execute("SELECT count(*) FROM jobs").fetchone() == (1,)


def test_shutdown_interrupts_child_and_timeout_reaps_it(queue, monkeypatch):
    original = subprocess.Popen
    children = []
    launched = threading.Event()

    def sleepy_child(args, **kwargs):
        child = original([sys.executable, "-c", "import time; time.sleep(60)"], **kwargs)
        children.append(child)
        launched.set()
        return child

    monkeypatch.setattr(subprocess, "Popen", sleepy_child)
    queue.enqueue("g", {1: {}})
    queue.start()
    assert launched.wait(5)
    queue.stop()
    assert children[0].poll() is not None
    wait_for(queue, ["queued"])
    monkeypatch.setattr(queue, "AUTO_TIMEOUT", .1)
    queue.start()
    wait_for(queue, ["failed"])
    assert len(children) == 2 and children[1].poll() is not None


def test_real_forced_turn_in_isolated_worker(queue):
    # This path exercises the real Python module without needing native GNU.
    board = BoardState.empty()
    board.points[0] = Point(PlayerColor.WHITE, 1)
    board.points[23] = Point(PlayerColor.BLACK, 1)
    board.borne_off_counts = {PlayerColor.WHITE: 14, PlayerColor.BLACK: 14}
    queue.enqueue("g", {3: {
        "board": TypeAdapter(BoardState).dump_python(board, mode="json"),
        "player": "WHITE", "dice": [2, 1], "played": [[1, None]], "context": [1, 1, 1],
    }})
    queue.start()
    assert wait_for(queue, ["forced"]) == [
        {"index": 3, "state": "forced", "full": False, "result": None},
    ]
