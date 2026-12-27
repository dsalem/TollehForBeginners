import assert from "node:assert/strict";
import test from "node:test";
import { verifyDice } from "../app/lib/verifyDice.ts";

// Independent vectors generated with Python hashlib.sha256 and hmac.digest.
const proof = {
  version: 1,
  server_seed: "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
  commitment: "630dcd2966c4336691125448bbb25b4ff412a49c732db2c8abc1b8581bd710dd",
  client_seed: "11".repeat(32),
  openings: [0, 4],
};

function roll(player, die_1, die_2, opening = false) {
  return { player, dice_roll: { die_1, die_2 }, opening };
}

const rolls = [
  roll("BLACK", 4, 3, true), // Ties 2-2 and 4-4, then White rolls 3 and Black rolls 4.
  roll("WHITE", 5, 3),
  roll("BLACK", 5, 5),
  roll("WHITE", 3, 5),
  roll("WHITE", 6, 5, true), // The same player can start the next game.
];

test("replays a match with tied openings, regular doubles, and a second game", async () => {
  assert.equal(await verifyDice(proof, rolls), true);
});

test("replays online contributions in order and skips byte 252 without skipping the roll", async () => {
  const guest = "22".repeat(32);
  const online = { ...proof, client_seed: proof.client_seed + ":" + guest, openings: [0] };
  const turns = [
    [5, 2], [2, 1], [5, 3], [3, 4], [5, 2], [2, 5], [4, 4], [6, 1], [1, 3],
    [5, 5], // Digest starts [252, 232, 94, 36].
  ].map(([a, b], i) => roll(i % 2 ? "WHITE" : "BLACK", a, b, i === 0));
  assert.equal(await verifyDice(online, turns), true);
  const reversed = { ...online, client_seed: guest + ":" + proof.client_seed };
  assert.equal(await verifyDice(reversed, turns), false);
});

test("rejects missing secrets, changes to either seed or commitment, and malformed proofs", async () => {
  for (const change of [
    { server_seed: null },
    { server_seed: proof.server_seed + "0" },
    { server_seed: "zz".repeat(32) },
    { server_seed: "ff".repeat(32) },
    { client_seed: "aa".repeat(32) },
    { client_seed: proof.client_seed + ":" },
    { commitment: "ff".repeat(32) },
    { version: 2 },
  ]) {
    assert.equal(await verifyDice({ ...proof, ...change }, rolls), false);
  }
  assert.equal(await verifyDice(proof, []), false);
});

test("detects a changed starter, repeated player, substituted dice, reordered or missing rolls", async () => {
  for (const [index, replacement] of [
    [0, roll("WHITE", 4, 3, true)],
    [0, roll("BLACK", 3, 4, true)],
    [1, roll("BLACK", 5, 3)],
    [1, roll("WHITE", 3, 5)],
    [2, roll("BLACK", 6, 6)],
    [3, { ...rolls[3], dice_roll: null }],
    [4, roll("WHITE", 6, 5, false)],
  ]) {
    const changed = [...rolls];
    changed[index] = replacement;
    assert.equal(await verifyDice(proof, changed), false);
  }
  assert.equal(await verifyDice(proof, rolls.slice(1)), false);
  assert.equal(await verifyDice(proof, [...rolls, rolls[4]]), false);
});

test("rejects duplicate, out-of-order, missing and out-of-range game openings", async () => {
  for (const openings of [[], [4], [0], [0, 4, 4], [0, 4, 2], [0, 4, 5], [0, 4, -1]]) {
    assert.equal(await verifyDice({ ...proof, openings }, rolls), false);
  }
});
