import test from "node:test";
import assert from "node:assert/strict";
import { compareLuck, impact, signedPoints } from "../app/lib/matchLuck.ts";

const white = { player: "WHITE" };
const black = { player: "BLACK" };

test("a good roll can be followed by a mistake", () => {
  const turn = { before: 0.4, best: 0.55, played: 0.5 };
  assert.equal(signedPoints(impact(turn).dice), "+15.0");
  assert.equal(impact(turn).cost.toFixed(1), "5.0");
});

test("opposing rolls and move costs are compared from either seat", () => {
  const chances = [
    { before: 0.42, best: 0.32, played: 0.32 },
    { before: 0.68, best: 0.79, played: 0.73 },
    { before: 0.27, best: 0.3, played: 0.29 },
  ];
  for (const [own, other] of [
    [white, black],
    [black, white],
  ]) {
    const result = compareLuck(chances, [own, other, own], other.player);
    assert.equal(result.luckier, other.player);
    assert.equal(result.diceGap, 18);
    assert.equal(result.betterPlay, own.player);
    assert.equal(result.playGap, 5);
    assert.equal(result.factor, "dice");
    assert.equal(result.swing, 1);
    assert.equal(result.sides[own.player].biggestCost, 2);
    assert.equal(result.sides[other.player].biggestCost, 1);
  }
});

test("move choices can outweigh an opponent's better dice", () => {
  const turns = [
    { before: 0.5, best: 0.65, played: 0.29 },
    { before: 0.71, best: 0.7, played: 0.7 },
  ];
  const result = compareLuck(turns, [white, black], "BLACK");
  assert.equal(result.factor, "moves");
  assert.equal(result.luckier, "WHITE");
  assert.equal(result.diceGap, 16);
  assert.equal(result.playGap, 36);
  assert.equal(compareLuck(turns, [white, black], "WHITE").factor, "unclear");
});

test("ties, tiny losses, missed turns and incomplete data are handled explicitly", () => {
  const t = { before: 0.5, best: 0.49999, played: 0.49999 };
  const result = compareLuck([t, t], [white, black], "BLACK");
  assert.equal(result.luckier, null);
  assert.equal(result.betterPlay, null);
  assert.equal(result.swing, -1);
  assert.equal(result.sides.BLACK.biggestCost, -1);
  assert.equal(signedPoints(impact(t).dice), "0.0");
  assert.equal(compareLuck([t], [white], "BLACK").sides.BLACK.turns, 0);
  assert.equal(compareLuck([], [], "WHITE"), null);
  assert.equal(compareLuck([t], [white, black], "WHITE"), null);
  assert.equal(compareLuck([{ ...t, played: NaN }], [white], "WHITE"), null);
});
