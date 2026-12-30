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
            # Only account-bound seats appear here. The summary contains no seat
            # tokens or dice secrets. Polling the lobby never loads match history.
            db.executescript("""
                CREATE TABLE IF NOT EXISTS social_rooms (
                    room TEXT PRIMARY KEY REFERENCES snapshots(key) ON DELETE CASCADE,
                    white TEXT NOT NULL, black TEXT NOT NULL, summary BLOB NOT NULL
                );
                CREATE INDEX IF NOT EXISTS rooms_white ON social_rooms(white);
                CREATE INDEX IF NOT EXISTS rooms_black ON social_rooms(black);
            """)

    def save(
        self, entries: dict[str, bytes], *, room: tuple[str, str, str, bytes] | None = None
    ) -> None:
        # Save a newly paired lobby and its game in the same transaction.
        now = int(time())
        rows = [(key, now, zlib.compress(value, 1)) for key, value in entries.items()]
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("PRAGMA foreign_keys = ON")
            db.execute("DELETE FROM snapshots WHERE updated < ?", (now - self.RETENTION_SECONDS,))
            db.executemany("INSERT OR REPLACE INTO snapshots VALUES (?, ?, ?)", rows)
            if room:
                db.execute("INSERT OR REPLACE INTO social_rooms VALUES (?, ?, ?, ?)", room)

    def rooms(self, user_id: str) -> list[bytes]:
        with closing(sqlite3.connect(self.path)) as db:
            return [row[0] for row in db.execute(
                """SELECT summary FROM social_rooms JOIN snapshots ON snapshots.key = room
                   WHERE (white = ? OR black = ?) AND updated >= ?
                   ORDER BY updated DESC, snapshots.rowid DESC""",
                (user_id, user_id, int(time()) - self.RETENTION_SECONDS),
            )]

    def remove_invite(self, code: str) -> None:
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("PRAGMA foreign_keys = ON")
            db.execute("DELETE FROM snapshots WHERE key = ?", ("lobby:" + code,))

    def load(self, key: str) -> bytes | None:
        with closing(sqlite3.connect(self.path)) as db:
            row = db.execute(
                "SELECT data FROM snapshots WHERE key = ? AND updated >= ?",
                (key, int(time()) - self.RETENTION_SECONDS),
            ).fetchone()
        return zlib.decompress(row[0]) if row else None
