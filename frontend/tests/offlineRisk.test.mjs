import test from "node:test";
import assert from "node:assert/strict";
import { offlineRisk } from "../app/lib/offlineRisk.ts";
import { initialBoard, legalTurns, other } from "../app/lib/offlineRules.ts";

function position(white, black, whiteBar = 0, blackBar = 0) {
  const board = initialBoard();
  board.points = board.points.map(() => ({ owner: null, checker_count: 0 }));
  board.bar_counts = { WHITE: whiteBar, BLACK: blackBar };
  for (const [owner, placements] of [["WHITE", white], ["BLACK", black]]) {
    for (const [point, checker_count] of Object.entries(placements)) {
      board.points[point - 1] = { owner, checker_count };
    }
  }
  return board;
}

test("races, made points, and checkers on the bar distinguish no contact from no shots", () => {
  const noShots = { hit_count: 0, points: [], total: 36 };
  const race = position({ 1: 1, 5: 1 }, { 20: 1 });
  assert.deepEqual(offlineRisk(race, "WHITE"), { ...noShots, contact: false });
  race.bar_counts.WHITE = 1;
  assert.deepEqual(offlineRisk(race, "WHITE"), { ...noShots, contact: true });
  assert.deepEqual(offlineRisk(initialBoard(), "BLACK"), { ...noShots, contact: true });
});

test("hit counts agree with the Python evaluator, including overlapping shots and bar entries", () => {
  // backend/app/shots.py hit_risk on these positions, in attacker's point order.
  const cases = [
    [position({ 5: 1, 8: 1 }, { 1: 2, 4: 2 }), "WHITE", 23, [[8, 19], [5, 21]]],
    [position({ 9: 2, 14: 1 }, { 3: 1, 8: 1, 16: 2 }), "BLACK", 24, [[3, 17], [8, 24]]],
    [position({ 1: 1, 2: 2, 3: 1, 6: 2 }, { 8: 2 }, 0, 1), "WHITE", 20, [[3, 13], [1, 11]]],
    [position({ 1: 1, 3: 2, 6: 1 }, { 2: 1, 5: 1, 7: 1 }), "BLACK", 21, [[2, 21], [5, 11]]],
    // Rolling 1–2 must use the 2, so hitting the blot with the 1 is illegal.
    [position({}, { 24: 1, 22: 2, 21: 2, 20: 2, 19: 2, 18: 2, 17: 2, 16: 2 }, 1), "BLACK", 9, [[24, 9]]],
  ];
  for (const [board, defender, hit_count, shots] of cases) {
    const before = structuredClone(board);
    assert.deepEqual(offlineRisk(board, defender), {
      contact: true, hit_count, points: shots.map(([point, count]) => ({ point, count })), total: 36,
    });
    assert.deepEqual(board, before);
  }
});

test("the fast search counts only hits available to a complete legal turn", () => {
  const board = position({ 5: 1, 8: 1, 14: 2, 16: 1 }, { 3: 1, 6: 2, 11: 1, 17: 2 });
  for (const player of ["BLACK", "WHITE"]) {
    const counts = {};
    let total = 0;
    for (let die_1 = 1; die_1 <= 6; die_1++) {
      for (let die_2 = 1; die_2 <= 6; die_2++) {
        const targets = new Set();
        for (const turn of legalTurns(board, other(player), { die_1, die_2 })) {
          for (const { to_point } of turn.moves) {
            if (to_point && board.points[to_point - 1].owner === player) targets.add(to_point);
          }
        }
        if (targets.size) total++;
        for (const point of targets) counts[point] = (counts[point] || 0) + 1;
      }
    }
    const risk = offlineRisk(board, player);
    assert.equal(risk.hit_count, total);
    assert.deepEqual(Object.fromEntries(risk.points.map(({ point, count }) => [point, count])), counts);
  }
});
