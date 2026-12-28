import assert from "node:assert/strict";
import test from "node:test";
import { diceHistory } from "../app/lib/diceHistory.ts";
import { diceRecord } from "../app/lib/diceRecord.ts";
import { diceStats } from "../app/lib/diceStats.ts";
import { verifyDice } from "../app/lib/verifyDice.ts";

const roll = (player, die_1, die_2) => ({ player, dice_roll: { die_1, die_2 } });
const played = (turn, moves = [{}]) => ({ ...turn, move_played: { ...turn, moves } });

test("the observed roll stays verifiable after resignation and a second opening-roll resignation", async () => {
  const start = {
    commitment: "630dcd2966c4336691125448bbb25b4ff412a49c732db2c8abc1b8581bd710dd",
    client_seed: "11".repeat(32),
  };
  const record = diceRecord("api");
  record.pin("game", start);
  const first = roll("BLACK", 4, 3);
  const regular = roll("WHITE", 5, 3);
  const second = roll("WHITE", 6, 5);
  const before = {
    move_history: [played(first)], opening_turns: [0],
    current_turn: regular.player, current_dice_roll: regular.dice_roll,
  };
  const proof = { ...start, version: 1, openings: [0], server_seed: null };
  record.observe("game", proof, diceHistory(before).rolls, false);

  const end = {
    ...proof, openings: [0, 2],
    server_seed: "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
  };
  const { rolls, rollTurns, allMapped } = diceHistory({
    ...before, opening_turns: end.openings, current_dice_roll: null,
    resignations: [{ ...regular, turn_index: 1 }, { ...second, turn_index: 1 }],
  });
  assert.equal(allMapped, true);
  assert.deepEqual(rollTurns, [{ index: 0, pass: false }, null, null]);
  assert.deepEqual(rolls, [
    { ...first, opening: true }, { ...regular, opening: false }, { ...second, opening: true },
  ]);
  assert.equal(diceStats(rolls).WHITE.rolls, 1);
  assert.equal(diceStats(rolls).BLACK.rolls, 0);
  const receipt = record.observe("game", end, rolls, true);
  assert.equal(receipt.failed, false);
  assert.equal(await verifyDice(end, receipt.rolls), true);
});

test("later checker reviews, forced passes and live dice retain distinct offsets", () => {
  const history = diceHistory({
    opening_turns: [0, 1, 2, 3],
    resignations: [
      { ...roll("WHITE", 4, 3), turn_index: 0 },
      { ...roll("BLACK", 6, 5), turn_index: 0 },
      { player: "BLACK", dice_roll: null, turn_index: 1 },
    ],
    move_history: [
      played(roll("WHITE", 3, 1)), played(roll("BLACK", 6, 2)), played(roll("WHITE", 1, 1), []),
    ],
    current_turn: "BLACK", current_dice_roll: { die_1: 6, die_2: 6 },
  });
  assert.deepEqual(history.rolls.map((r) => r.opening), [true, true, true, true, false, false]);
  assert.deepEqual(history.rollTurns, [
    null, null, { index: 0, pass: false }, { index: 1, pass: false }, { index: 2, pass: true }, null,
  ]);
  assert.equal(diceStats(history.rolls).WHITE.doubles, 1);
  assert.equal(diceStats(history.rolls).BLACK.doubles, 1);
});

test("an out-of-range resignation cannot be silently omitted from a verified receipt", () => {
  const history = diceHistory({
    move_history: [], current_dice_roll: null,
    resignations: [{ ...roll("BLACK", 4, 3), turn_index: 1 }],
  });
  assert.equal(history.allMapped, false);
});
