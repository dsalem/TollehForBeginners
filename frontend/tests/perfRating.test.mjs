import test from "node:test";
import assert from "node:assert/strict";
import { computePerfFor, perfFromMoveHistory, tierForPR } from "../app/lib/perfRating.ts";

test("PR averages equity loss over all graded turns for the selected player", () => {
  const perf = computePerfFor([
    { player: "WHITE", classification: "INACCURACY", equity_loss: 0.03 },
    { player: "BLACK", classification: "BLUNDER", equity_loss: 0.2 },
    { player: "WHITE", classification: "GOOD", equity_loss: 0 },
  ], "WHITE");
  assert.deepEqual(perf, {
    movesAnalyzed: 2, totalEquityLoss: 0.03, pr: 15, tier: "Intermediate",
    small: 1, medium: 0, blunders: 0,
  });
});

test("tier thresholds include the exact cutoff and use the unrounded PR", () => {
  for (const [cutoff, at, above] of [
    [5, "World Class", "Expert"],
    [8, "Expert", "Advanced"],
    [12, "Advanced", "Intermediate"],
    [18, "Intermediate", "Casual"],
    [25, "Casual", "Beginner"],
  ]) {
    assert.equal(tierForPR(cutoff), at);
    assert.equal(tierForPR(cutoff + 0.001), above);
  }
});

test("ungraded turns do not dilute ratings or contribute to mistake counts", () => {
  const { white, black } = perfFromMoveHistory([
    { player: "WHITE", analysis_result: null },
    { player: "BLACK", analysis_result: { classification: "ERROR", equity_loss: 0.0625 } },
    { player: "BLACK", analysis_result: null },
    { player: "BLACK", analysis_result: { classification: "BLUNDER", equity_loss: 0.125 } },
  ]);
  assert.equal(white.movesAnalyzed, 0);
  assert.equal(black.movesAnalyzed, 2);
  assert.equal(black.pr, 93.75);
  assert.equal(black.medium, 1);
  assert.equal(black.blunders, 1);
});
