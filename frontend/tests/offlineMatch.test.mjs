import assert from "node:assert/strict";
import test from "node:test";
import { diceHistory } from "../app/lib/diceHistory.ts";
import { advanceOffline, analyzeOffline, startOffline } from "../app/lib/offlineMatch.ts";
import { initialBoard, legalTurns } from "../app/lib/offlineRules.ts";
import { drill, lessons, pairMove } from "../app/lib/practice.ts";

function dice(...values) {
  return () => {
    assert.ok(values.length, "An extra die was drawn");
    return values.shift();
  };
}

function start(mode = "LOCAL", length = 5, ...rolls) {
  return startOffline(mode, length, "EXPERT", dice(...rolls));
}

function advance(game, action, ...rolls) {
  return advanceOffline(game, action, dice(...rolls));
}

function play(game) {
  const turns = legalTurns(game.board_state, game.current_turn, game.current_dice_roll);
  return advance(game, { type: "move", moves: turns[0]?.moves ?? [] });
}

test("opening ties reroll, higher die starts, and regular doubles survive a reload", () => {
  const opening = start("LOCAL", 5, 2, 2, 3, 5);
  assert.equal(opening.current_turn, "BLACK");
  assert.deepEqual(opening.current_dice_roll, { die_1: 5, die_2: 3 });
  assert.throws(() => advance(opening, { type: "roll" }), /already rolled/);
  assert.throws(() => advance(opening, { type: "double" }), /before rolling/);
  const next = play(opening);
  assert.equal(next.current_turn, "WHITE");
  assert.equal(next.current_dice_roll, null);
  assert.equal(opening.turn_history.length, 0);
  assert.equal(opening.offline.revision, 0);
  assert.deepEqual(opening.board_state, initialBoard());
  const rolled = advance(next, { type: "roll" }, 2, 2);
  const restored = JSON.parse(JSON.stringify(rolled));
  assert.throws(() => advance(restored, { type: "roll" }), /already rolled/);
  const moved = play(restored);
  assert.equal(moved.turn_history[1].moves.length, 4);
  assert.equal(moved.offline.revision, 3);
  assert.deepEqual(diceHistory(moved).rolls.map(r => r.opening), [true, false]);
});

test("illegal plays, incomplete turns, and acting for the computer are rejected", () => {
  const game = start("VS_COMPUTER", 1, 3, 1);
  const saved = structuredClone(game);
  for (const moves of [[], [[8, 5]], [[8, 3], [6, 5]]]) {
    assert.throws(() => advance(game, { type: "move", moves: moves.map(pairMove) }), /legal play/);
  }
  assert.throws(() => advance(game, { type: "computer" }), /your turn/);
  assert.deepEqual(game, saved);
  const next = play(game);
  assert.throws(() => advance(next, { type: "roll" }), /your turn/);
  const rolled = advance(next, { type: "computer" }, 4, 5);
  assert.equal(rolled.computer_turn_phase, "THINKING");
  const moved = advance(JSON.parse(JSON.stringify(rolled)), { type: "computer" });
  assert.deepEqual(moved.last_computer_roll, { die_1: 4, die_2: 5 });
  assert.deepEqual(moved.last_computer_move, moved.turn_history[1]);
  assert.equal(moved.current_turn, "WHITE");
  assert.equal(moved.computer_turn_phase, "IDLE");
});

test("a blocked player must pass, including on a computer turn", () => {
  for (const mode of ["LOCAL", "VS_COMPUTER"]) {
    const game = start(mode, 1, 1, 2);
    const board = game.board_state;
    board.bar_counts.BLACK = 2;
    board.points[0] = { owner: "WHITE", checker_count: 2 };
    board.points[1] = { owner: "WHITE", checker_count: 2 };
    board.points[12].checker_count -= 4;
    const next = advance(game, mode === "LOCAL" ? { type: "move", moves: [] } : { type: "computer" });
    assert.equal(next.current_turn, "WHITE");
    assert.equal(next.current_dice_roll, null);
    assert.deepEqual(next.board_state, board);
    assert.deepEqual(diceHistory(next).rollTurns, [{ index: 0, pass: true }]);
  }
});

test("taking transfers the cube, passing a redouble awards the pre-offer stake", () => {
  const before = play(start("LOCAL", 5, 5, 3));
  const offer = advance(before, { type: "double" });
  assert.equal(offer.cube_offered_by, "BLACK");
  assert.throws(() => advance(offer, { type: "roll" }), /pending offer/);
  assert.throws(() => advance(offer, { type: "answerResignation", accept: true }), /No pending/);
  const taken = advance(offer, { type: "answerDouble", accept: true });
  assert.equal(taken.cube_value, 2);
  assert.equal(taken.cube_owner, "WHITE");
  assert.equal(taken.current_turn, "BLACK");
  assert.throws(() => advance(taken, { type: "double" }), /own the cube/);
  const next = play(advance(taken, { type: "roll" }, 3, 1));
  const redouble = advance(next, { type: "double" });
  const passed = advance(redouble, { type: "answerDouble", accept: false }, 1, 6);
  assert.equal(passed.game_results[0].reason, "pass");
  assert.deepEqual(passed.score, { WHITE: 2, BLACK: 0 });
  assert.equal(passed.cube_owner, null);
  assert.equal(passed.cube_value, 1);
  assert.deepEqual(passed.opening_turns, [0, 2]);
  assert.equal(passed.current_turn, "BLACK");
});

test("resignation preserves exposed dice when declined and triggers exactly one Crawford game", () => {
  const opening = start("LOCAL", 3, 2, 4);
  const offer = advance(opening, { type: "resign", multiplier: 2 });
  const decline = advance(offer, { type: "answerResignation", accept: false });
  assert.deepEqual(decline.current_dice_roll, opening.current_dice_roll);
  assert.deepEqual(decline.resignations, []);
  const crawford = advance(offer, { type: "answerResignation", accept: true }, 4, 1);
  assert.equal(crawford.is_crawford, true);
  assert.equal(crawford.score.WHITE, 2);
  assert.deepEqual(crawford.opening_turns, [0, 1]);
  assert.deepEqual(diceHistory(crawford).rolls.map(r => r.opening), [true, true]);
  const blocked = play(crawford);
  assert.throws(() => advance(blocked, { type: "double" }), /Crawford/);
  assert.throws(() => advance(blocked, { type: "resign", multiplier: 2 }), /single/);
  const resign = advance(crawford, { type: "resign", multiplier: 1 });
  const next = advance(resign, { type: "answerResignation", accept: true }, 4, 3);
  assert.equal(next.is_crawford, false);
  assert.deepEqual(next.score, { WHITE: 2, BLACK: 1 });
  assert.equal(advance(play(next), { type: "double" }).cube_offered_by, "BLACK");
});

test("the computer accepts a match-winning resignation and completed games reject further actions", () => {
  const opening = start("VS_COMPUTER", 1, 3, 2);
  assert.throws(() => advance(opening, { type: "resign", multiplier: 2 }), /single/);
  const result = advance(opening, { type: "resign", multiplier: 1 });
  assert.equal(result.winner, "BLACK");
  assert.equal(result.game_results[0].reason, "resignation");
  assert.equal(result.turn_history.length, 0);
  assert.deepEqual(diceHistory(result).rolls[0].dice_roll, opening.current_dice_roll);
  assert.throws(() => advance(result, { type: "roll" }), /active offline/);
});

test("offline practice accepts tutorial plays and grades equivalent opening orders equally", () => {
  for (const { board, moves } of lessons) {
    const played = analyzeOffline(board, moves.map(pairMove));
    assert.ok(played.sequences.some(sequence => JSON.stringify(sequence) === JSON.stringify(moves)));
    assert.ok(played.feedback);
  }
  const position = drill("openings", 0);
  const hint = analyzeOffline(position);
  assert.equal(hint.feedback, null);
  const reversed = [...hint.analysis.best_move.move.moves].reverse();
  const { feedback } = analyzeOffline(position, reversed);
  assert.equal(feedback.classification, "GOOD");
  assert.equal(feedback.equity_loss, 0);
  assert.throws(() => analyzeOffline(position, reversed.slice(1)), /legal play/);
});

for (const mode of ["LOCAL", "VS_COMPUTER"]) {
  test(mode + " can play a complete match using only local actions", () => {
    let seed = 27;
    const draw = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return 1 + Math.floor(seed * 6 / 2 ** 32);
    };
    let game = startOffline(mode, 3, "EXPERT", draw);
    for (let i = 0; i < 1500 && !game.winner; i++) {
      let action;
      if (game.cube_offered_by) action = { type: "answerDouble", accept: true };
      else if (game.resignation_offer) action = { type: "answerResignation", accept: true };
      else if (mode === "VS_COMPUTER" && game.current_turn === "BLACK") action = { type: "computer" };
      else if (!game.current_dice_roll) action = { type: "roll" };
      else {
        const turns = legalTurns(game.board_state, game.current_turn, game.current_dice_roll);
        action = { type: "move", moves: turns[0]?.moves ?? [] };
      }
      game = advanceOffline(game, action, draw);
    }
    assert.ok(game.winner);
    assert.ok(game.score[game.winner] >= 3);
    assert.equal(game.game_results.length, game.opening_turns.length);
    assert.equal(game.move_history.length, game.turn_history.length);
    assert.ok(game.move_history.some(t => t.player === "BLACK" && t.move_played.moves.length));
    assert.equal(game.current_dice_roll, null);
    assert.deepEqual(game.game_results.at(-1).score_after, game.score);
    assert.equal(diceHistory(game).rolls.filter(r => r.opening).length, game.game_results.length);
  });
}
