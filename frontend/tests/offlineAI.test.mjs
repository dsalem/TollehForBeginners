import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptsResignation, chooseTurn, computerResignation, cubeDecision, rankTurns, winChance,
} from "../app/lib/offlineAI.ts";
import { applyTurn, boardHash, initialBoard, legalTurns } from "../app/lib/offlineRules.ts";

function game(board = initialBoard()) {
  return {
    board_state: board, current_turn: "BLACK", current_dice_roll: null, cube_offered_by: null,
    score: { WHITE: 0, BLACK: 0 }, cube_value: 1, match_length: 5,
  };
}

// Specify each player's remaining distances from the tray.
function race(white, black) {
  const board = initialBoard();
  board.points = board.points.map(() => ({ owner: null, checker_count: 0 }));
  for (const [player, distances] of [["WHITE", white], ["BLACK", black]]) {
    board.borne_off_counts[player] = 15 - distances.length;
    for (const distance of distances) {
      const point = board.points[player === "WHITE" ? distance - 1 : 24 - distance];
      point.owner = player;
      point.checker_count++;
    }
  }
  return board;
}

test("ranking preserves legal turns, deduplicates resulting boards and mirrors opening plays", () => {
  const board = initialBoard();
  for (const player of ["BLACK", "WHITE"]) {
    for (const dice_roll of [{ die_1: 2, die_2: 6 }, { die_1: 6, die_2: 2 }]) {
      const turns = legalTurns(board, player, dice_roll);
      const ranked = rankTurns(board, player, turns);
      const hash = turn => boardHash(applyTurn(board, turn));
      assert.equal(ranked.length, new Set(turns.map(hash)).size);
      assert.equal(ranked.length, new Set(ranked.map(({ turn }) => hash(turn))).size);
      assert.ok(ranked.length < turns.length);
      for (const [i, { score, turn }] of ranked.entries()) {
        assert.ok(turns.includes(turn));
        assert.ok(score >= 0 && score <= (i ? ranked[i - 1].score : 1));
      }
      const edges = ranked[0].turn.moves.map(m => [m.from_point, m.to_point]).sort();
      assert.deepEqual(edges, player === "WHITE" ? [[13, 11], [24, 18]] : [[1, 7], [12, 14]]);
    }
  }
  assert.deepEqual(board, initialBoard());
});

test("difficulty weights match the server and adjust to shorter lists", () => {
  const board = initialBoard();
  const ranked = rankTurns(board, "BLACK", legalTurns(board, "BLACK", { die_1: 3, die_2: 1 }));
  const frequencies = (difficulty, length) => {
    const shortlist = ranked.slice(0, length);
    const counts = shortlist.map(() => 0);
    for (let i = 0; i < 1000; i++) {
      const chosen = chooseTurn(shortlist, difficulty, () => (i + 0.5) / 1000);
      counts[shortlist.findIndex(c => c.turn === chosen)]++;
    }
    return counts;
  };
  assert.deepEqual(frequencies("BEGINNER", 6), [200, 200, 200, 200, 200, 0]);
  assert.deepEqual(frequencies("INTERMEDIATE", 4), [500, 300, 200, 0]);
  assert.deepEqual(frequencies("INTERMEDIATE", 2), [625, 375]);
  assert.deepEqual(frequencies("ADVANCED", 3), [800, 200, 0]);
  assert.deepEqual(frequencies("EXPERT", 2), [1000, 0]);
  assert.equal(chooseTurn(ranked.slice(0, 1), "BEGINNER", assert.fail), ranked[0].turn);
});

test("small races match the server's exact bearoff evaluator and respect who rolls next", () => {
  assert.equal(winChance(initialBoard(), "WHITE"), 0.5);
  assert.equal(winChance(race([6], [1]), "WHITE"), 27 / 36);
  assert.equal(winChance(race([6], [1]), "BLACK"), 1);
  assert.equal(winChance(race([6, 6, 6], [6, 6, 6]), "WHITE"), 0.7128081434751625);
  const board = race([1], [2, 4]);
  const turns = legalTurns(board, "BLACK", { die_1: 2, die_2: 4 });
  const ranked = rankTurns(board, "BLACK", turns);
  assert.equal(ranked[0].score, 1);
  assert.equal(applyTurn(board, ranked[0].turn).borne_off_counts.BLACK, 15);
});

test("doubling considers the score and plays on for a guaranteed gammon", () => {
  const even = game();
  assert.deepEqual(cubeDecision(even), { double: false, take: true });
  even.score = { WHITE: 4, BLACK: 3 };
  assert.equal(cubeDecision(even).double, true);
  const certain = game(race(Array(5).fill(6), [1]));
  assert.deepEqual(cubeDecision(certain), { double: true, take: false });
  certain.cube_offered_by = "BLACK";
  assert.equal(cubeDecision(certain).take, false);
  assert.deepEqual(cubeDecision(game(race(Array(15).fill(6), [1]))), { double: false, take: false });
});

test("computer concedes only forced races, skips declined offers, and can improve to a gammon", () => {
  assert.equal(computerResignation(game()), null);
  assert.equal(computerResignation(game(race([1], [6, 6, 6, 6]))), null);
  const single = game(race([1], Array(9).fill(6)));
  assert.equal(computerResignation(single), 1);
  assert.equal(computerResignation(single, 1), null);
  assert.equal(computerResignation(game(race([1], Array(15).fill(6)))), null);
  const gammon = game(race([1], Array(15).fill(12)));
  assert.equal(computerResignation(gammon, 1), 2);
  assert.equal(computerResignation(gammon, 2), null);
  gammon.score.WHITE = 4;
  assert.equal(computerResignation(gammon), 1);
});

test("computer declines an underpriced single but accepts a match win or full loss", () => {
  const state = game(race(Array(15).fill(6), [1]));
  state.current_turn = "WHITE";
  assert.equal(acceptsResignation(state, 1), false);
  assert.equal(acceptsResignation(state, 2), true);
  state.score.BLACK = 4;
  assert.equal(acceptsResignation(state, 1), true);
});
