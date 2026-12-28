import test from "node:test";
import assert from "node:assert/strict";
import { cubeAction, cubeGroups, cubeHasCheckerTurn, cubeLabel, cubeSummary, cubeTitle } from "../app/lib/cubeReview.ts";

const row = (player, action, verdict = "correct", cube_value = 1) =>
  ({ player, action, verdict, cube_value });
const records = [
  row("WHITE", "roll"), row("BLACK", "roll", "error"),
  row("WHITE", "double"), row("BLACK", "take"),
  row("BLACK", "double", "error", 2), row("WHITE", "pass", "error", 2),
  row("BLACK", "roll"), row("WHITE", "roll", "error"),
];

test("focus on a player's actual offers, replies and missed doubles, starting on the first error", () => {
  const white = cubeGroups(records, "WHITE");
  assert.deepEqual(white.personal, [0, 2, 5, 7]);
  assert.deepEqual(white.focus, [2, 5, 7]);
  assert.equal(white.first, 5);
  const black = cubeGroups(records, "BLACK");
  assert.deepEqual(black.focus, [1, 3, 4]);
  assert.equal(black.first, 1);
  assert.deepEqual(cubeGroups(records, null).focus, [1, 2, 3, 4, 5, 7]);
  assert.equal(black.all.length, records.length);
  assert.equal(cubeSummary(records, "BLACK"), "1 missed double · 1 incorrect offer · Correct take");
  assert.equal(cubeSummary(records, "WHITE"), "1 missed double · Should have taken");
});

test("each side of an offer has its own verdict and stake", () => {
  assert.equal(cubeTitle(records[4]), "Should have rolled");
  assert.equal(cubeTitle(records[5]), "Should have taken");
  assert.equal(cubeTitle(row("WHITE", "roll", "error", 4)), "Missed redouble");
  assert.equal(cubeTitle(row("BLACK", "take", "error")), "Should have passed");
  assert.equal(cubeTitle(row("WHITE", "pass")), "Correct pass");
  assert.equal(cubeTitle({ ...records[4], too_good: true }), "Too good to double");
  assert.equal(cubeAction("double", 2), "Redouble to 4");
  assert.equal(cubeAction("take", 2), "Take at 4");
  assert.equal(cubeAction("pass", 2), "Pass for 2");
  assert.equal(cubeLabel({ ...records[5], game_number: 2, turn_index: 10, response: "pass" }, "You"), "G2 · You · Pass");
  assert.equal(cubeLabel({ ...records[1], turn_index: 18 }, "Black"), "T19 · Black · Missed ×2");
});

test("cube choices followed by resignation use the game number and omit checker links", () => {
  for (const action of ["double", "take", "roll"]) {
    const d = { ...row("WHITE", action), game_number: 2, turn_index: 10,
      response: action === "roll" ? null : "take", has_checker_turn: false };
    assert.equal(cubeHasCheckerTurn(d), false);
    assert.match(cubeLabel(d, "You"), /^G2 · /);
    assert.match(cubeLabel({ ...d, has_checker_turn: true }, "You"), /^T11 · /);
  }
});

test("routine rolls, tied choices and opponent-only histories can still be reviewed", () => {
  const rolls = [row("BLACK", "roll", "close"), row("WHITE", "roll")];
  assert.deepEqual(cubeGroups(rolls, "WHITE").focus, [1]);
  assert.deepEqual(cubeGroups(rolls, null).errors, []);
  assert.equal(cubeTitle(rolls[0]), "Either choice works");
  assert.equal(cubeSummary(rolls, "BLACK"), "1 reviewed · No errors");
  assert.equal(cubeGroups([rolls[0]], "WHITE").first, 0);
  assert.equal(cubeSummary([rolls[0]], "WHITE"), "Opponent’s decisions");
});
