import test from "node:test";
import assert from "node:assert/strict";
import { diceStats } from "../app/lib/diceStats.ts";

const roll = (player, die_1, die_2, opening = false) => ({
  player, dice_roll: { die_1, die_2 }, opening,
});

test("roll-offs in every game stay out of both players’ statistics", () => {
  const empty = { rolls: 0, doubles: 0, average: null, faces: [0, 0, 0, 0, 0, 0] };
  assert.deepEqual(diceStats([]), { WHITE: empty, BLACK: empty });
  const stats = diceStats([
    roll("WHITE", 6, 1, true),
    roll("BLACK", 2, 1),
    roll("BLACK", 5, 4, true),
  ]);
  assert.deepEqual(stats.WHITE, empty);
  assert.deepEqual(stats.BLACK, { rolls: 1, doubles: 0, average: 3, faces: [1, 1, 0, 0, 0, 0] });
});

test("both faces count once each even when doubles allow four moves", () => {
  const stats = diceStats([roll("WHITE", 6, 6), roll("BLACK", 5, 2), roll("WHITE", 3, 2)]);
  assert.deepEqual(stats.WHITE, { rolls: 2, doubles: 1, average: 8.5, faces: [0, 1, 1, 0, 0, 2] });
  assert.deepEqual(stats.BLACK, { rolls: 1, doubles: 0, average: 7, faces: [0, 1, 0, 0, 1, 0] });
});

test("the same state counted again leaves identical rolls on separate turns intact", () => {
  const snapshot = [roll("WHITE", 1, 6), roll("BLACK", 4, 1), roll("WHITE", 6, 1)];
  const stats = diceStats(snapshot);
  assert.deepEqual(diceStats(snapshot), stats);
  assert.deepEqual(stats.WHITE, { rolls: 2, doubles: 0, average: 7, faces: [2, 0, 0, 0, 0, 2] });
});

test("one of every ordered pair gives six doubles and a mean of seven", () => {
  const all = Array.from({ length: 36 }, (_, i) => roll("BLACK", 1 + Math.floor(i / 6), 1 + i % 6));
  assert.deepEqual(diceStats(all).BLACK, {
    rolls: 36, doubles: 6, average: 7, faces: [12, 12, 12, 12, 12, 12],
  });
});
