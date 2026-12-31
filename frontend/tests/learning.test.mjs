import test from "node:test";
import assert from "node:assert/strict";
import { checkerTrend, localDay, readProgress, recordCubeReview, recordLearningMatch, recordLesson,
  streak, summarize, topic } from "../app/lib/learning.ts";
import { dailyPositions } from "../app/lib/dailyPositions.ts";
import { analyzeOffline } from "../app/lib/offlineMatch.ts";
import { boardHash } from "../app/lib/offlineRules.ts";
import { cubeLessons, dailyPuzzle, drill, lessons, nextMoves, pairMove, practiceRoll } from "../app/lib/practice.ts";
import { planTurn } from "../app/lib/turnPlayback.ts";

const storage = new Map();
globalThis.window = { localStorage: {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
} };

test("all practice boards have 15 checkers apiece and valid dice", () => {
  const positions = [...lessons, ...cubeLessons].map(l => l.board);
  for (const skill of ["openings", "safety", "hits", "bearoff"]) {
    for (let i = 0; i < 15; i++) positions.push(drill(skill, i));
  }
  for (let i = 0; i < dailyPositions.length; i++) positions.push(dailyPuzzle(i).position);
  for (const { board_before: board, dice_roll: dice } of positions) {
    assert.equal(board.points.length, 24);
    for (const die of Object.values(dice)) assert.ok(die >= 1 && die <= 6);
    for (const player of ["WHITE", "BLACK"]) {
      const total = board.points.filter(p => p.owner === player).reduce((n, p) => n + p.checker_count, 0);
      assert.equal(total + board.bar_counts[player] + board.borne_off_counts[player], 15);
    }
  }
});

test("daily puzzles offer distinct midgames with one strong outcome and no first-choice shortcut", () => {
  const boards = new Set();
  let doubles = 0;
  for (let day = 0; day < dailyPositions.length; day++) {
    const { position, clue } = dailyPuzzle(day);
    const { board_before: board, dice_roll: dice } = position;
    assert.ok(clue);
    assert.deepEqual(board.borne_off_counts, { WHITE: 0, BLACK: 0 });
    boards.add(boardHash(board));
    assert.notDeepEqual(dice, dailyPuzzle(day + 1).position.dice_roll);
    if (dice.die_1 === dice.die_2) doubles++;

    const { analysis, sequences } = analyzeOffline(position);
    // Count different end boards, not permutations of the same moves.
    const [best, runnerUp] = analysis.candidates;
    assert.ok(analysis.candidates.length >= 20, `Too few decisions on day ${day}`);
    assert.ok(best.equity - runnerUp.equity > .02, `Multiple Good outcomes on day ${day}`);
    const first = sequences[0].map(pairMove);
    assert.notEqual(analyzeOffline(position, first).feedback.classification, "GOOD", `First choices solve day ${day}`);
  }
  assert.equal(boards.size, dailyPositions.length);
  assert.ok(doubles > 0);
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

test("one tap per guided step handles the prescribed die, the bar and bearing off", () => {
  for (const { board, moves } of lessons) {
    const draft = [];
    for (const pair of moves) {
      const roll = practiceRoll(board, draft, nextMoves([moves], draft), false);
      assert.equal(roll.canSwap, false);
      assert.equal(roll.tap(12), undefined);
      const step = roll.tap(pair[0]);
      assert.deepEqual(step, pairMove(pair));
      if (step.to_point !== null) assert.equal(roll.active, (step.from_point ?? 25) - step.to_point);
      draft.push(step);
    }
    const finished = practiceRoll(board, draft, [], false);
    assert.equal(finished.active, null);
    assert.equal(finished.tap(moves[0][0]), undefined);
  }
});

test("practice taps prefer the higher die, respect swaps and track a forced fallback through undo", () => {
  const position = drill("openings", 0);
  const { sequences } = analyzeOffline(position);
  const first = practiceRoll(position, [], nextMoves(sequences, []), false);
  assert.equal(first.canSwap, true);
  assert.deepEqual(first.tap(8), pairMove([8, 5]));
  const swapped = practiceRoll(position, [], nextMoves(sequences, []), true);
  assert.deepEqual(swapped.tap(8), pairMove([8, 7]));
  const fromBlocked = swapped.tap(13);
  assert.deepEqual(fromBlocked, pairMove([13, 10]));
  const next = practiceRoll(position, [fromBlocked], nextMoves(sequences, [fromBlocked]), true);
  assert.equal(next.active, 1);
  assert.equal(next.canSwap, false);
  assert.deepEqual(next.tap(6), pairMove([6, 5]));
  assert.equal(practiceRoll(position, [], nextMoves(sequences, []), true).active, 1);
});

test("a Black retry can enter from the bar with either die", () => {
  const position = structuredClone(drill("openings", 0));
  position.player = "BLACK";
  position.board_before.points[0].checker_count--;
  position.board_before.bar_counts.BLACK++;
  const moves = nextMoves(analyzeOffline(position).sequences, []);
  assert.deepEqual(practiceRoll(position, [], moves, false).tap(null), pairMove([null, 3]));
  assert.deepEqual(practiceRoll(position, [], moves, true).tap(null), pairMove([null, 1]));
});

test("daily doubles allow all four taps, then lock the completed turn", () => {
  const day = dailyPositions.findIndex(([, , [a, b]]) => a === b);
  const { position } = dailyPuzzle(day);
  const { sequences, analysis } = analyzeOffline(position);
  const draft = [];
  for (const move of analysis.best_move.move.moves) {
    const roll = practiceRoll(position, draft, nextMoves(sequences, draft), false);
    assert.equal(roll.canSwap, false);
    const step = roll.tap(move.from_point);
    assert.equal(step.to_point, move.to_point);
    draft.push(step);
  }
  assert.equal(draft.length, 4);
  assert.equal(practiceRoll(position, draft, nextMoves(sequences, draft), false).active, null);
  assert.equal(analyzeOffline(position, draft).feedback.classification, "GOOD");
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
