"""Commit before receiving the player's randomness. Reveal only after the match."""

from dataclasses import dataclass
from hashlib import sha256
from hmac import digest
from secrets import token_hex
from threading import Lock
from time import monotonic
from typing import Literal

from pydantic import BaseModel, Field


class DiceRequest(BaseModel):
    commitment: str = Field(pattern=r"^[0-9a-f]{64}$")
    client_seed: str = Field(pattern=r"^[0-9a-f]{64}$")


@dataclass
class DiceProof:
    commitment: str
    client_seed: str
    server_seed: str | None
    openings: list[int]
    version: Literal[1] = 1


@dataclass(frozen=True)
class DiceSequence:
    server_seed: str
    client_seed: str

    def proof(self, openings: list[int], *, finished: bool) -> DiceProof:
        return DiceProof(
            sha256(bytes.fromhex(self.server_seed)).hexdigest(),
            self.client_seed,
            self.server_seed if finished else None,
            list(openings),
        )

    def pair(self, index: int, *, opening: bool) -> tuple[int, int]:
        # The index counts played turns, including forced passes. Reading a
        # position twice never consumes a roll. No board or difficulty input.
        key = bytes.fromhex(self.server_seed)
        attempt = 0
        while True:
            message = f"tolleh:v1:{self.client_seed}:{index}:{attempt}".encode("ascii")
            block = digest(key, message, "sha256")
            # Exactly 42 byte values per face. Reject the four excess values.
            faces = [value % 6 + 1 for value in block if value < 252]
            if len(faces) >= 2 and (not opening or faces[0] != faces[1]):
                return faces[0], faces[1]
            attempt += 1


# The production API uses one process. Only this short pre-game handshake is
# transient. Once consumed, the secret travels with the saved match or lobby.
_pending: dict[str, tuple[float, str]] = {}
_lock = Lock()
_lifetime = 300


def commit() -> str:
    seed = token_hex(32)
    commitment = sha256(bytes.fromhex(seed)).hexdigest()
    with _lock:
        now = monotonic()
        while _pending:
            oldest = next(iter(_pending))
            if len(_pending) < 4096 and _pending[oldest][0] > now:
                break
            del _pending[oldest]
        _pending[commitment] = (now + _lifetime, seed)
    return commitment


def consume(request: DiceRequest) -> DiceSequence | None:
    with _lock:
        ticket = _pending.pop(request.commitment, None)
    if ticket is None or ticket[0] <= monotonic():
        return None
    return DiceSequence(ticket[1], request.client_seed)
