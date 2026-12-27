"""Compressed match and lobby snapshots for a single server with a mounted disk."""

import os
import sqlite3
import zlib
from contextlib import closing
from pathlib import Path
from time import time


class SnapshotStore:
    # Limit storage on the small volume. Reading a match does not extend its life.
    RETENTION_SECONDS = 7 * 24 * 60 * 60

    @classmethod
    def configured(cls) -> "SnapshotStore | None":
        directory = os.getenv("TOLLEH_DATA_DIR") or os.getenv("RAILWAY_VOLUME_MOUNT_PATH")
        return cls(Path(directory) / "matches.db") if directory else None

    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute(
                "CREATE TABLE IF NOT EXISTS snapshots ("
                "key TEXT PRIMARY KEY, updated INTEGER NOT NULL, data BLOB NOT NULL)"
            )
            db.execute("CREATE INDEX IF NOT EXISTS by_time ON snapshots(updated)")

    def save(self, entries: dict[str, bytes]) -> None:
        # Save a newly paired lobby and its game in the same transaction.
        now = int(time())
        rows = [(key, now, zlib.compress(value, 1)) for key, value in entries.items()]
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("DELETE FROM snapshots WHERE updated < ?", (now - self.RETENTION_SECONDS,))
            db.executemany("INSERT OR REPLACE INTO snapshots VALUES (?, ?, ?)", rows)

    def load(self, key: str) -> bytes | None:
        with closing(sqlite3.connect(self.path)) as db:
            row = db.execute(
                "SELECT data FROM snapshots WHERE key = ? AND updated >= ?",
                (key, int(time()) - self.RETENTION_SECONDS),
            ).fetchone()
        return zlib.decompress(row[0]) if row else None
