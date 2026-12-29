"""Server-awarded online match results, separate from the resettable device record."""

import sqlite3
from contextlib import closing
from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel

from . import accounts, stats_db

router = APIRouter()
RatingResult = dict[str, dict[str, int]]


def init_db() -> None:
    with stats_db._LOCK, closing(stats_db._connect()) as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS rated_matches (
                sequence INTEGER PRIMARY KEY,
                game_id TEXT NOT NULL UNIQUE,
                white_id TEXT NOT NULL REFERENCES users(id),
                black_id TEXT NOT NULL REFERENCES users(id),
                white_score INTEGER NOT NULL,
                black_score INTEGER NOT NULL,
                winner TEXT NOT NULL CHECK (winner IN ('WHITE', 'BLACK')),
                white_before INTEGER NOT NULL,
                black_before INTEGER NOT NULL,
                white_delta INTEGER NOT NULL,
                CHECK (white_id <> black_id)
            );
            CREATE INDEX IF NOT EXISTS rated_white ON rated_matches(white_id);
            CREATE INDEX IF NOT EXISTS rated_black ON rated_matches(black_id);
            """
        )


def _result(white: int, black: int, delta: int) -> RatingResult:
    return {
        "WHITE": {"before": white, "after": white + delta},
        "BLACK": {"before": black, "after": black - delta},
    }


def _lookup(db: sqlite3.Connection, game_id: str) -> RatingResult | None:
    row = db.execute(
        "SELECT white_before, black_before, white_delta FROM rated_matches WHERE game_id = ?",
        (game_id,),
    ).fetchone()
    return _result(*row) if row else None


def get_result(game_id: str) -> RatingResult | None:
    with stats_db._LOCK, closing(stats_db._connect()) as db:
        return _lookup(db, game_id)


def record_match(
    game_id: str,
    white_id: str,
    black_id: str,
    white_score: int,
    black_score: int,
    winner: Literal["WHITE", "BLACK"],
) -> RatingResult:
    """Apply one zero-sum Elo change per completed match, including across retries."""
    with stats_db._LOCK, closing(stats_db._connect()) as db, db:
        # stats_db connections default to autocommit. Lock before reading either rating.
        db.execute("BEGIN IMMEDIATE")
        previous = _lookup(db, game_id)
        if previous is not None:
            return previous

        ratings = dict(
            db.execute("SELECT id, rating FROM users WHERE id IN (?, ?)", (white_id, black_id))
        )
        if len(ratings) != 2:
            raise ValueError("Rated matches require two distinct accounts.")
        white, black = ratings[white_id], ratings[black_id]
        expected = 1 / (1 + 10 ** ((black - white) / 400))
        delta = round(32 * (int(winner == "WHITE") - expected))

        db.execute(
            """INSERT INTO rated_matches
                (game_id, white_id, black_id, white_score, black_score, winner,
                 white_before, black_before, white_delta)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (game_id, white_id, black_id, white_score, black_score, winner, white, black, delta),
        )
        db.executemany(
            "UPDATE users SET rating = rating + ? WHERE id = ?",
            [(delta, white_id), (-delta, black_id)],
        )
        return _result(white, black, delta)


class Opponent(BaseModel):
    user: accounts.User
    wins: int
    losses: int
    points_for: int
    points_against: int


@router.get("/opponents")
def get_opponents(user: accounts.CurrentUser) -> list[Opponent]:
    """Combine both seating positions, starting with the latest opponent."""
    with stats_db._LOCK, closing(stats_db._connect()) as db:
        rows = db.execute(
            """
            WITH played(sequence, opponent, won, scored, conceded) AS (
                SELECT sequence, black_id, winner = 'WHITE', white_score, black_score
                FROM rated_matches WHERE white_id = ?
                UNION ALL
                SELECT sequence, white_id, winner = 'BLACK', black_score, white_score
                FROM rated_matches WHERE black_id = ?
            )
            SELECT id, username, rating, SUM(won), COUNT(*) - SUM(won), SUM(scored), SUM(conceded)
            FROM played JOIN users ON id = opponent
            GROUP BY opponent ORDER BY MAX(sequence) DESC
            """,
            (user.id, user.id),
        ).fetchall()
    return [
        Opponent(
            user=accounts.User(id=uid, username=name, rating=rating),
            wins=wins,
            losses=losses,
            points_for=scored,
            points_against=conceded,
        )
        for uid, name, rating, wins, losses, scored, conceded in rows
    ]
