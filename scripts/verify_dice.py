#!/usr/bin/env python3
"""Replay a Tolleh dice receipt offline with Python's standard library.

Without a separate starting commitment this checks only internal consistency.
Compare the client seed and full roll history with your own records, too.
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import re
import sys
from itertools import count
from pathlib import Path


def roll(server: bytes, client: str, turn: int, opening: bool) -> tuple[int, int]:
    for attempt in count():
        message = f"tolleh:v1:{client}:{turn}:{attempt}".encode("utf-8")
        digest = hmac.digest(server, message, "sha256")
        # Skip 252..255 so each face has exactly 42 possible byte values.
        dice = [byte % 6 + 1 for byte in digest if byte < 252]
        if len(dice) >= 2 and (not opening or dice[0] != dice[1]):
            return dice[0], dice[1]


def verify(receipt: dict, commitment: str | None = None) -> int:
    if not isinstance(receipt, dict) or not isinstance(receipt.get("game_id"), str) or not receipt["game_id"]:
        raise ValueError("Missing game ID.")
    start, proof, rolls = (receipt.get(key) for key in ("start", "proof", "rolls"))
    if not isinstance(start, dict) or not isinstance(proof, dict):
        raise ValueError("Missing start or proof details.")
    if type(proof.get("version")) is not int or proof["version"] != 1:
        raise ValueError("Expected a version 1 proof.")
    if not isinstance(rolls, list) or not rolls:
        raise ValueError("Missing roll history.")

    server, client = proof.get("server_seed"), proof.get("client_seed")
    if not isinstance(server, str) or not re.fullmatch("[0-9a-f]{64}", server):
        raise ValueError("Missing or invalid server seed. Download the receipt after the match.")
    if not isinstance(client, str) or not re.fullmatch("[0-9a-f]{64}(:[0-9a-f]{64})?", client):
        raise ValueError("Invalid client seed.")
    if start.get("client_seed") != client:
        raise ValueError("The client seed changed from the start of the receipt.")
    key = bytes.fromhex(server)
    digest = hashlib.sha256(key).hexdigest()
    if start.get("commitment") != digest or proof.get("commitment") != digest:
        raise ValueError("Server seed does not match the receipt's commitment.")
    if commitment is not None and commitment.lower() != digest:
        raise ValueError("Server seed does not match your separately saved commitment.")

    openings = proof.get("openings")
    if (
        not isinstance(openings, list) or not openings or openings[0] != 0
        or any(type(i) is not int or not 0 <= i < len(rolls) for i in openings)
        or openings != sorted(set(openings))
    ):
        raise ValueError("Invalid opening turn indices.")
    opening_set = set(openings)
    for index, entry in enumerate(rolls):
        opening = index in opening_set
        if not isinstance(entry, dict) or entry.get("opening") is not opening:
            raise ValueError(f"Turn {index + 1} has an incorrect opening marker.")
        first, second = roll(key, client, index, opening)
        if opening:
            # White rolls first in the roll-off. The log puts the higher die first.
            player = "WHITE" if first > second else "BLACK"
            first, second = max(first, second), min(first, second)
        if entry.get("player") != player:
            raise ValueError(f"Turn {index + 1} belongs to {player}.")
        dice = entry.get("dice_roll")
        if (
            not isinstance(dice, dict)
            or type(dice.get("die_1")) is not int
            or type(dice.get("die_2")) is not int
            or (dice["die_1"], dice["die_2"]) != (first, second)
        ):
            raise ValueError(f"Turn {index + 1} should be {first}-{second}.")
        player = "BLACK" if player == "WHITE" else "WHITE"
    return len(rolls)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path, help="Downloaded JSON receipt")
    parser.add_argument("--commitment", help="Commitment saved separately before the match")
    args = parser.parse_args()
    try:
        receipt = json.loads(args.receipt.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        parser.error(f"Cannot read receipt. {exc}")
    try:
        total = verify(receipt, args.commitment)
    except ValueError as exc:
        print(f"Verification failed. {exc}", file=sys.stderr)
        return 1
    print(f"All {total} recorded rolls match the proof.")
    if args.commitment is None:
        print("Internal consistency only. Supply --commitment to check your saved starting commitment.")
    else:
        print("The server seed matches your separately saved starting commitment.")
    print("Compare the client seed and full roll history with your own records, too.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
