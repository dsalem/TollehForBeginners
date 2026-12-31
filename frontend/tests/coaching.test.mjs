import assert from "node:assert/strict";
import test from "node:test";
import { atGameBreak, canBlockOpponent, gameLabel, goodPlay, hitChance, hitLesson, winSeries } from "../app/lib/coaching.ts";
import { defaults, loadPreferences, savePreferences } from "../app/lib/tableSettings.ts";

test("risk describes rolls that allow a hit, including a riskier suggested move", () => {
  const risk = { total: 36, hit_count: 26 };
  const safe = { total: 36, hit_count: 0 };
  assert.equal(hitChance(risk), "72%");
  assert.match(hitLesson(risk, safe), /26 of 36 rolls.*no shot/);
  assert.match(hitLesson(safe, risk), /up from 0/);
  assert.equal(hitLesson(safe, safe), null);
});

test("hints only describe a block when an opponent could still land there", () => {
  const board = { bar_counts: { WHITE: 0, BLACK: 0 },
    points: [{ owner: "WHITE" }, { owner: null }, { owner: "BLACK" }] };
  assert.equal(canBlockOpponent(board, "WHITE", 1), false);
  assert.equal(canBlockOpponent(board, "BLACK", 1), false);
  board.points.reverse();
  assert.equal(canBlockOpponent(board, "WHITE", 1), true);
  assert.equal(canBlockOpponent(board, "BLACK", 1), true);
  board.points.reverse();
  board.bar_counts.BLACK = 1;
  assert.equal(canBlockOpponent(board, "WHITE", 1), true);
});

test("win chart keeps the same viewpoint across opponents, openings and games", () => {
  const chances = [{ before: .5, played: .75 }, { before: .25, played: .375 }, { before: .5, played: .25 }];
  const history = [{ player: "WHITE" }, { player: "BLACK" }, { player: "BLACK" }];
  const points = winSeries(chances, history, "WHITE", [0, 2]);
  assert.deepEqual(points.map(p => p.after), [.75, .625, .75]);
  assert.deepEqual(points.map(p => p.game), [1, 1, 2]);
  assert.equal(winSeries(chances, history, "BLACK")[0].after, .25);
  assert.deepEqual(winSeries([], history, "WHITE"), []);
});

test("a resignation after the opening roll has a recap even without a checker turn", () => {
  const result = { game_number: 1, reason: "resignation", points_won: 2, cube_value: 1 };
  const game = { winner: null, opening_turns: [0, 1], move_history: [] };
  assert.equal(atGameBreak(game, result), true);
  assert.equal(atGameBreak({ ...game, winner: "BLACK" }, result), false);
  assert.equal(gameLabel(result), "Gammon resigned");
  game.move_history.push({ game_number: 2 });
  assert.equal(atGameBreak(game, result), false);
});

test("only good plays with a real choice receive encouragement", () => {
  const grade = { classification: "GOOD", choice_count: 2, explanation: { best_reasons: ["Point 5 secured."] } };
  assert.equal(goodPlay(grade), "Point 5 secured.");
  assert.equal(goodPlay({ ...grade, choice_count: 1 }), null);
  assert.equal(goodPlay({ ...grade, classification: "ERROR" }), null);
  assert.equal(goodPlay(null), null);
});

test("preferences survive reload and ignore unusable saved themes", t => {
  let saved;
  globalThis.localStorage = { getItem: () => saved, setItem: (_, data) => { saved = data; } };
  t.after(() => { delete globalThis.localStorage; });
  const chosen = { table: "coast", pieces: "ruby", sound: true, risk: false, pauseReview: false };
  savePreferences(chosen);
  assert.deepEqual(loadPreferences(), chosen);
  saved = '{"table":"coast","pieces":"ruby","sound":true,"risk":false}';
  assert.deepEqual(loadPreferences(), { ...chosen, pauseReview: true });
  saved = '{"table":"constructor","pieces":"removed"}';
  assert.deepEqual(loadPreferences(), defaults);
  saved = "broken";
  assert.deepEqual(loadPreferences(), defaults);
});
