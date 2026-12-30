import test from "node:test";
import assert from "node:assert/strict";
import { checkerTrend, localDay, readProgress, recordCubeReview, recordLearningMatch, recordLesson,
  streak, summarize, topic } from "../app/lib/learning.ts";
import { cubeLessons, dailyPuzzle, drill, lessons, nextMoves, pairMove } from "../app/lib/practice.ts";
import { planTurn } from "../app/lib/turnPlayback.ts";

const storage = new Map();
globalThis.window = { localStorage: {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
} };

test("all practice boards have 15 checkers apiece and valid dice", () => {
  const positions = [...lessons, ...cubeLessons].map(l => l.board);
  for (let i = 0; i < 60; i++) positions.push(dailyPuzzle(i).position);
  for (const { board_before: board, dice_roll: dice } of positions) {
    assert.equal(board.points.length, 24);
    for (const die of Object.values(dice)) assert.ok(die >= 1 && die <= 6);
    for (const player of ["WHITE", "BLACK"]) {
      const total = board.points.filter(p => p.owner === player).reduce((n, p) => n + p.checker_count, 0);
      assert.equal(total + board.bar_counts[player] + board.borne_off_counts[player], 15);
    }
  }
});

test("guided steps actually make a point, hit, re-enter and bear off", () => {
  const boards = lessons.map(({ board, moves }) => {
    const frames = planTurn(board.board_before, { player: board.player, moves: moves.map(pairMove) });
    assert.equal(frames.length, moves.length);
    return frames.at(-1).after;
  });
  assert.equal(boards[1].points[4].checker_count, 2);
  assert.equal(boards[2].bar_counts.BLACK, 1);
  assert.equal(boards[3].bar_counts.WHITE, 0);
  assert.equal(boards[4].borne_off_counts.WHITE, 15);
});

test("candidate continuations preserve both die orders and deduplicate common prefixes", () => {
  const sequences = [[[8, 5], [6, 5]], [[6, 5], [8, 5]], [[6, 5], [5, 2]]];
  assert.equal(nextMoves(sequences, []).length, 2);
  assert.deepEqual(nextMoves(sequences, [pairMove([8, 5])]), [pairMove([6, 5])]);
  assert.equal(nextMoves(sequences, [pairMove([6, 5])]).length, 2);
  assert.deepEqual(nextMoves(sequences, sequences[1].map(pairMove)), []);
});

test("local daily puzzle stays fixed, rotates and records a streak once per date", () => {
  const day = localDay(new Date(2026, 11, 31, 23, 59));
  assert.equal(localDay(new Date(2027, 0, 1)), day + 1);
  assert.deepEqual(dailyPuzzle(day), dailyPuzzle(day));
  assert.notDeepEqual(dailyPuzzle(day), dailyPuzzle(day + 1));
  for (const today of [day, day, day + 1]) recordLesson("daily", today, "one");
  const { solved } = readProgress("one");
  assert.equal(solved.length, 2);
  assert.equal(streak(solved, day + 1), 2);
  assert.equal(streak(solved, day + 2), 2);
  assert.equal(streak(solved, day + 3), 0);
  assert.equal(readProgress().solved.length, 0);
});

test("progress excludes opponents, forced moves, unfinished and local games, and repeated submissions", () => {
  const move = { moves: [pairMove([8, 5])] };
  const error = { ...drill("openings", 0), move_played: move, analysis_result: {
    best_move: move, classification: "ERROR", equity_loss: 0.05, choice_count: 3,
  }};
  const hit = { ...error, ...lessons[2].board, move_played: { moves: [pairMove([6, 2])] } };
  assert.equal(topic(hit), "hits");
  const game = { game_id: "one", match_length: 3, winner: "BLACK", mode: "VS_COMPUTER",
    move_history: [error, { ...error, player: "BLACK" }, { ...error, analysis_result: { ...error.analysis_result, choice_count: 1 } },
      { ...error, ...drill("bearoff", 1), analysis_result: { ...error.analysis_result, classification: "GOOD" } }] };
  recordLearningMatch({ ...game, winner: null }, "WHITE", "two");
  recordLearningMatch({ ...game, mode: "LOCAL" }, "WHITE", "two");
  assert.deepEqual(readProgress("two").matches, []);
  recordLearningMatch(game, "WHITE", "two");
  recordLearningMatch(game, "WHITE", "two");
  const cubes = [{ player: "WHITE", verdict: "close" }, { player: "BLACK", verdict: "error" }];
  recordCubeReview(game.game_id, cubes, "WHITE", "two");
  const { matches } = readProgress("two");
  assert.equal(matches.length, 1);
  assert.equal(matches[0].mistakes.length, 1);
  assert.equal(matches[0].mistakes[0].position.match_length, 3);
  assert.equal(matches[0].mistakes[0].position.analysis_result, undefined);
  const { scores, suggested } = summarize(matches);
  assert.equal(suggested, "openings");
  assert.deepEqual(scores.openings, { total: 1, good: 0 });
  assert.deepEqual(scores.bearoff, { total: 1, good: 1 });
  assert.deepEqual(scores.cube, { total: 1, good: 1 });
  assert.equal(readProgress("one").matches.length, 0);
  assert.equal(checkerTrend(matches), null);
  const earlier = structuredClone(matches[0]);
  earlier.scores.bearoff.good = 0;
  assert.deepEqual(checkerTrend([matches[0], earlier]), { previous: 0, latest: 50, size: 1 });
});
