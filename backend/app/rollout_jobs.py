"""A persistent, single-worker queue for post-match checker rollouts."""

from __future__ import annotations

from contextlib import closing, contextmanager, suppress
import json
import logging
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import threading
from time import time
from zlib import crc32

from . import stats_db


logger = logging.getLogger(__name__)


class RolloutQueueFull(RuntimeError):
    """A manual rollout would exceed the server's pending work limit."""


def _lower_priority(pid: int) -> None:
    # The API is threaded, so avoid preexec_fn. The child waits for input
    # before doing any work. Linux limits apply only to the isolated child.
    if sys.platform == "linux":
        import resource

        with suppress(OSError):
            os.setpriority(os.PRIO_PROCESS, pid, 10)
        with suppress(OSError, ValueError):
            limit = 512 * 1024 * 1024
            resource.prlimit(pid, resource.RLIMIT_AS, (limit, limit))


class RolloutJobs:
    RETENTION_SECONDS = 7 * 24 * 60 * 60
    MAX_PENDING = 1024
    RESERVED_FULL = 64
    AUTO_TIMEOUT = 45
    FULL_TIMEOUT = 120

    @classmethod
    def configured(cls) -> RolloutJobs:
        directory = os.getenv("TOLLEH_DATA_DIR") or os.getenv("RAILWAY_VOLUME_MOUNT_PATH")
        root = Path(directory) if directory else stats_db._DB_PATH.parent
        return cls(root / "rollouts.db")

    def __init__(self, path: Path):
        self.path = path
        self._guard = threading.Lock()
        self._wake = threading.Event()
        self._stopping = threading.Event()
        self._thread: threading.Thread | None = None
        self._child: subprocess.Popen | None = None
        path.parent.mkdir(parents=True, exist_ok=True)
        with self._db() as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS jobs (
                    game_id TEXT NOT NULL,
                    turn_index INTEGER NOT NULL,
                    created REAL NOT NULL,
                    is_full INTEGER NOT NULL,
                    state TEXT NOT NULL,
                    payload TEXT,
                    result TEXT,
                    PRIMARY KEY (game_id, turn_index)
                );
                CREATE INDEX IF NOT EXISTS by_age ON jobs(created);
                CREATE INDEX IF NOT EXISTS pending ON jobs(is_full DESC, created)
                    WHERE state='queued' OR state='running';
            """)

    @contextmanager
    def _db(self):
        with closing(sqlite3.connect(self.path, timeout=2)) as db, db:
            yield db

    def start(self) -> None:
        """Called once by the single API server on startup, including after a crash."""
        with self._guard:
            if self._thread and self._thread.is_alive():
                return
            with self._db() as db:
                db.execute("DELETE FROM jobs WHERE created < ?", (time() - self.RETENTION_SECONDS,))
                db.execute("UPDATE jobs SET state='queued' WHERE state='running'")
            self._stopping.clear()
            self._thread = threading.Thread(target=self._worker, name="rollouts", daemon=True)
            self._thread.start()

    def stop(self) -> None:
        with self._guard:
            self._stopping.set()
            self._wake.set()
            thread = self._thread
            if self._child:
                with suppress(OSError):
                    self._child.kill()
        if thread:
            thread.join(timeout=3)

    def enqueue(self, game_id: str, jobs: dict[int, dict], *, full: bool = False) -> None:
        if not jobs:
            return
        now = time()
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("DELETE FROM jobs WHERE created < ?", (now - self.RETENTION_SECONDS,))
            pending = db.execute(
                "SELECT count(*) FROM jobs WHERE state='queued' OR state='running'"
            ).fetchone()[0]
            previous = {
                index: (state, was_full)
                for index, state, was_full in db.execute(
                    "SELECT turn_index, state, is_full FROM jobs WHERE game_id=?", (game_id,)
                )
            }
            for index, payload in jobs.items():
                state, was_full = previous.get(index, (None, False))
                # Automatic scheduling is strictly insert-only. A full request
                # can upgrade an automatic job or retry a failed computation.
                if state and (not full or state == "forced" or (was_full and state != "failed")):
                    continue
                if state not in ("queued", "running"):
                    if pending >= self.MAX_PENDING and full:
                        raise RolloutQueueFull("Rollout queue is full. Try again later.")
                    if not full and pending >= self.MAX_PENDING - self.RESERVED_FULL:
                        logger.warning("Automatic rollout queue is full")
                        break
                    pending += 1
                # Keep the original expiry and the last completed estimate
                # visible while its higher-trial replacement is in progress.
                db.execute("""
                    INSERT INTO jobs(game_id, turn_index, created, is_full, state, payload)
                    VALUES (?, ?, ?, ?, 'queued', ?)
                    ON CONFLICT(game_id, turn_index) DO UPDATE SET
                        is_full=1, state='queued', payload=excluded.payload
                """, (game_id, index, now, full, json.dumps(payload, separators=(",", ":"), allow_nan=False)))
        self._wake.set()

    def status(self, game_id: str) -> dict:
        with self._db() as db:
            rows = db.execute("""
                SELECT turn_index, state, is_full, result FROM jobs
                WHERE game_id=? AND created>=? ORDER BY turn_index
            """, (game_id, time() - self.RETENTION_SECONDS))
            return {"turns": [
                {"index": index, "state": state, "full": bool(full),
                 "result": json.loads(result) if result else None}
                for index, state, full, result in rows
            ]}

    def _claim(self):
        with self._db() as db:
            db.execute("DELETE FROM jobs WHERE created < ?", (time() - self.RETENTION_SECONDS,))
            return db.execute("""
                UPDATE jobs SET state='running' WHERE rowid=(
                    SELECT rowid FROM jobs WHERE state='queued'
                    ORDER BY is_full DESC, created, rowid LIMIT 1
                ) RETURNING game_id, turn_index, is_full, payload
            """).fetchone()

    def _worker(self) -> None:
        while True:
            # Clear before checking either signal so a concurrent stop or
            # enqueue cannot be lost just before the worker goes to sleep.
            self._wake.clear()
            if self._stopping.is_set():
                return
            try:
                job = self._claim()
            except sqlite3.Error:
                logger.exception("Cannot claim a rollout")
                self._stopping.wait(2)
                continue
            if job is None:
                self._wake.wait(3600)
                continue
            game_id, index, full, data = job
            result = None
            try:
                payload = json.loads(data)
                payload.update(trials=1296 if full else 216, depth=8 if full else 6,
                               seed=crc32(f"{game_id}:{index}".encode()))
                response = self._run(payload, self.FULL_TIMEOUT if full else self.AUTO_TIMEOUT)
                if response.get("forced") is True:
                    state = "forced"
                else:
                    if (response.get("trials") != payload["trials"]
                            or response.get("depth") != payload["depth"]
                            or response.get("basis") not in ("game", "match")
                            or not isinstance(response.get("candidates"), list)
                            or not response["candidates"]):
                        raise ValueError("Invalid rollout result")
                    result = json.dumps(response, separators=(",", ":"), allow_nan=False)
                    state = "done"
            except Exception:
                if self._stopping.is_set():
                    state = "queued"
                else:
                    logger.exception("Rollout failed for turn %d", index)
                    state = "failed"

            # A request for more trials can arrive while the child runs.
            # Never let that old computation overwrite the queued upgrade.
            while True:
                try:
                    with self._db() as db:
                        db.execute("""
                            UPDATE jobs SET state=?, result=coalesce(?, result),
                                payload=CASE WHEN ?='queued' THEN payload END
                            WHERE game_id=? AND turn_index=? AND state='running' AND is_full=?
                        """, (state, result, state, game_id, index, full))
                    break
                except sqlite3.Error:
                    logger.exception("Cannot save rollout")
                    if self._stopping.wait(2):
                        return  # Still marked running, recovered on next startup.

    def _run(self, payload: dict, timeout: int) -> dict:
        # Both 'backend.app' in the repository and 'app' in Docker must
        # resolve the same package independently of the API's working dir.
        root = Path(__file__).resolve().parents[len(__package__.split("."))]
        flags = 0
        if sys.platform == "win32":
            flags = subprocess.CREATE_NO_WINDOW | subprocess.BELOW_NORMAL_PRIORITY_CLASS
        with self._guard:
            if self._stopping.is_set():
                raise InterruptedError
            self._child = child = subprocess.Popen(
                [sys.executable, "-m", f"{__package__}.paired_rollout"],
                cwd=root, creationflags=flags, stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                env={**os.environ, "OMP_NUM_THREADS": "1", "OPENBLAS_NUM_THREADS": "1"},
            )
        try:
            with child:
                _lower_priority(child.pid)
                try:
                    output, _ = child.communicate(json.dumps(payload).encode(), timeout=timeout)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.communicate()
                    raise
                if child.returncode:
                    raise subprocess.CalledProcessError(child.returncode, child.args)
                return json.loads(output)
        finally:
            with self._guard:
                self._child = None
