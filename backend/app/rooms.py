"""Private lobby summaries for matches played across devices and sessions."""

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import BaseModel

from . import accounts, stats_db
from .domain import BoardState, GameState, PlayerColor
from .snapshots import SnapshotStore


@lru_cache(maxsize=4)
def _account_store(path: Path) -> SnapshotStore:
    return SnapshotStore(path)


def store(snapshots: SnapshotStore | None) -> SnapshotStore:
    # Even local installations without a match volume persist registered
    # matches alongside accounts. Guest matches retain their old lifetime.
    return snapshots or _account_store(stats_db._DB_PATH)


class Room(BaseModel):
    lobby_code: str
    white: str
    black: str
    match_length: int
    game_id: str | None = None
    white_name: str = ""
    black_name: str = ""
    white_score: int = 0
    black_score: int = 0
    action: Literal["invite", "move", "double", "resignation", "finished"] = "invite"
    actor: str | None = None
    live_invite: bool = False

    def row(self) -> tuple[str, str, str, bytes]:
        return "lobby:" + self.lobby_code, self.white, self.black, self.model_dump_json().encode()

    def for_player(self, user_id: str) -> dict:
        first = self.white == user_id
        return {
            "lobby_code": self.lobby_code,
            "game_id": self.game_id,
            "opponent": self.black_name if first else self.white_name,
            "match_length": self.match_length,
            "score": self.white_score if first else self.black_score,
            "opponent_score": self.black_score if first else self.white_score,
            "action": self.action,
            "your_turn": self.actor == user_id,
        }


def list_rooms(snapshots: SnapshotStore | None, user_id: str) -> list[Room]:
    return [Room.model_validate_json(value) for value in store(snapshots).rooms(user_id)]


def active_room(
    code: str, players: dict[PlayerColor, accounts.User], game: GameState
) -> Room:
    white, black = players[PlayerColor.WHITE], players[PlayerColor.BLACK]
    room = Room(
        lobby_code=code, white=white.id, black=black.id, match_length=game.match_length,
        game_id=game.game_id, white_name=white.username, black_name=black.username,
        white_score=game.score_white, black_score=game.score_black,
    )
    if game.winner:
        room.action = "finished"
    elif game.cube_offered_by:
        room.action = "double"
        room.actor = players[BoardState.opponent(game.cube_offered_by)].id
    elif game.resignation_offer:
        room.action = "resignation"
        room.actor = players[BoardState.opponent(game.resignation_offer.player)].id
    else:
        room.action = "move"
        room.actor = players[game.current_turn].id
    return room
