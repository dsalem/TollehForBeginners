import test from "node:test";
import assert from "node:assert/strict";
import { applyTurn, boardHash, initialBoard, legalTurns, other, winMultiplier } from "../app/lib/offlineRules.ts";
import { computePipCount } from "../app/lib/boardAdapter.ts";

function position(white, black) {
  const board = initialBoard();
  board.points = board.points.map(() => ({ owner: null, checker_count: 0 }));
  for (const [owner, placements] of [["WHITE", white], ["BLACK", black]]) {
    for (const [point, checker_count] of Object.entries(placements)) {
      board.points[point - 1] = { owner, checker_count };
    }
  }
  return board;
}

function plays(board, player, die_1, die_2) {
  return legalTurns(board, player, { die_1, die_2 });
}

function path(turn) {
  return turn.moves.map(({ from_point, to_point }) => [from_point, to_point]);
}

test("all 36 rolls from the starting position agree with Python for both sides", () => {
  // BoardState.initial().generate_legal_turn_moves(..., deduplicate_final_states=False)
  const counts = [
    [245, 30, 31, 27, 15, 19],
    [30, 538, 35, 37, 17, 28],
    [31, 35, 536, 34, 18, 28],
    [27, 37, 34, 411, 18, 28],
    [15, 17, 18, 18, 15, 14],
    [19, 28, 28, 28, 14, 71],
  ];
  const board = initialBoard();
  for (const player of ["WHITE", "BLACK"]) {
    assert.equal(computePipCount(board, player), 167);
    for (let a = 1; a <= 6; a++) {
      for (let b = 1; b <= 6; b++) {
        const turns = plays(board, player, a, b);
        assert.equal(turns.length, counts[a - 1][b - 1]);
        for (const turn of turns) {
          assert.equal(turn.moves.length, a === b ? 4 : 2);
          const after = applyTurn(board, turn);
          assert.equal(computePipCount(after, player), 167 - (a === b ? 4 * a : a + b));
          assert.equal(computePipCount(after, other(player)), 167);
        }
      }
    }
  }
  assert.deepEqual(board, initialBoard());
});

test("different play orders are legal even when there is only one possible outcome", () => {
  const board = position({ 6: 1 }, {});
  const turns = plays(board, "WHITE", 2, 1);
  assert.deepEqual(turns.map(path), [[[6, 4], [4, 3]], [[6, 5], [5, 3]]]);
  assert.equal(boardHash(applyTurn(board, turns[0])), boardHash(applyTurn(board, turns[1])));
});

test("a blocked entry is a pass even with other checkers free to move", () => {
  const board = position({ 9: 1 }, { 23: 2, 24: 2 });
  board.bar_counts.WHITE = 1;
  assert.deepEqual(plays(board, "WHITE", 1, 2), []);
});

test("use both dice when possible, or the larger if only one can be used", () => {
  const board = position({}, { 14: 2 });
  board.bar_counts.WHITE = 1;
  for (const [a, b] of [[5, 6], [6, 5]]) {
    assert.deepEqual(plays(board, "WHITE", a, b).map(path), [[[null, 19]]]);
  }
  // Both entries are open, but only the smaller entry leaves a second play.
  const both = position({ 13: 1 }, { 8: 2, 14: 2 });
  both.bar_counts.WHITE = 1;
  assert.deepEqual(plays(both, "WHITE", 6, 5).map(path), [[[null, 20], [13, 7]]]);
  const otherBoard = position({ 4: 2 }, { 2: 1 });
  assert.deepEqual(plays(otherBoard, "BLACK", 2, 1).map(path), [[[2, 3], [3, 5]]]);
});

test("enter every checker first, hit a blot, and stop short if blocked on doubles", () => {
  const board = position({ 3: 1, 6: 2 }, {});
  board.bar_counts.BLACK = 2;
  const turns = plays(board, "BLACK", 3, 3);
  assert.deepEqual(turns.map(path), [[[null, 3], [null, 3]]]);
  const after = applyTurn(board, turns[0]);
  assert.deepEqual(after.bar_counts, { BLACK: 0, WHITE: 1 });
  assert.deepEqual(after.points[2], { owner: "BLACK", checker_count: 2 });
  assert.equal(board.bar_counts.BLACK, 2);
});

test("bearing off starts only when all remaining checkers reach home", () => {
  const board = position({ 1: 1, 7: 1 }, {});
  const turns = plays(board, "WHITE", 1, 6);
  assert.ok(turns.every((turn) => turn.moves[0].from_point === 7));
  assert.ok(turns.some((turn) => turn.moves[1].to_borne_off));
});

test("exact dice can bear off a nearer checker, oversized dice only the furthest", () => {
  const board = position({}, { 21: 1, 24: 1 });
  board.borne_off_counts.BLACK = 13;
  const oversize = plays(board, "BLACK", 6, 6);
  assert.deepEqual(oversize.map(path), [[[21, null], [24, null]]]);
  assert.equal(applyTurn(board, oversize[0]).borne_off_counts.BLACK, 15);
  const exact = plays(board, "BLACK", 1, 4);
  assert.ok(exact.some((turn) => turn.moves[0].from_point === 24 && turn.moves[0].to_borne_off));
});

test("single, gammon and backgammon scoring is symmetric", () => {
  for (const winner of ["WHITE", "BLACK"]) {
    const loser = other(winner);
    const board = position({}, {});
    board.borne_off_counts[winner] = 15;
    board.points[11] = { owner: loser, checker_count: 15 };
    assert.equal(winMultiplier(board, winner), 2);
    board.points[11].checker_count--;
    board.bar_counts[loser] = 1;
    assert.equal(winMultiplier(board, winner), 3);
    board.bar_counts[loser] = 0;
    board.points[winner === "WHITE" ? 5 : 18] = { owner: loser, checker_count: 1 };
    assert.equal(winMultiplier(board, winner), 3);
    board.points[11].checker_count--;
    board.borne_off_counts[loser] = 1;
    assert.equal(winMultiplier(board, winner), 1);
  }
});
