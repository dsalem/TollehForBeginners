import { checkerPath, flightTimeline } from "../app/lib/checkerPath.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { computePipCount } from "../app/lib/boardAdapter.ts";
import { canStepComputer, isOpponentTurn, planTurn } from "../app/lib/turnPlayback.ts";

function position() {
  return {
    points: Array.from({ length: 24 }, () => ({owner: null, checker_count: 0})),
    bar_counts: { WHITE: 0, BLACK: 0 },
    borne_off_counts: { WHITE: 0, BLACK: 0 },
  };
}

function black(...moves) {
  return {
    player: "BLACK",
    moves: moves.map(([from, to]) => ({
      player: "BLACK", from_point: from, to_point: to,
      from_bar: from === null, to_borne_off: to === null,
    })),
  };
}

test("both sides start 167 pips from bearing off and move in opposite directions", () => {
  const board = position();
  for (const [point, count] of [[24, 2], [13, 5], [8, 3], [6, 5]]) {
    board.points[point - 1] = { owner: "WHITE", checker_count: count };
    board.points[24 - point] = { owner: "BLACK", checker_count: count };
  }
  assert.equal(computePipCount(board, "WHITE"), 167);
  assert.equal(computePipCount(board, "BLACK"), 167);
  const [move] = planTurn(board, black([1, 5]));
  assert.equal(computePipCount(move.after, "BLACK"), 163);
  assert.equal(computePipCount(move.after, "WHITE"), 167);
});

test("computer and online moves play only for their opponent", () => {
  assert.equal(isOpponentTurn("VS_COMPUTER", null, "BLACK"), true);
  assert.equal(isOpponentTurn("VS_COMPUTER", null, "WHITE"), false);
  assert.equal(isOpponentTurn("ONLINE_MULTIPLAYER", "BLACK", "WHITE"), true);
  assert.equal(isOpponentTurn("ONLINE_MULTIPLAYER", "WHITE", "WHITE"), false);
  assert.equal(isOpponentTurn("ONLINE_MULTIPLAYER", null, "BLACK"), false);
  assert.equal(isOpponentTurn("LOCAL", null, "BLACK"), false);
});

test("a computer resignation pauses stepping until the player replies", () => {
  const turn = { mode: "VS_COMPUTER", current_turn: "BLACK", winner: null, cube_offered_by: null };
  assert.equal(canStepComputer(turn), true);
  for (const multiplier of [1, 2]) {
    const pending = { ...turn, resignation_offer: { player: "BLACK", multiplier } };
    assert.equal(canStepComputer(structuredClone(pending)), false);
    const declined = { ...pending, resignation_offer: null };
    assert.equal(canStepComputer(declined), true);
    assert.equal(canStepComputer({ ...declined, winner: "WHITE" }), false);
    assert.equal(canStepComputer({ ...declined, current_turn: "WHITE" }), false);
  }
  assert.equal(canStepComputer({ ...turn, cube_offered_by: "BLACK" }), false);
  assert.equal(canStepComputer({ ...turn, mode: "LOCAL" }), false);
  assert.equal(canStepComputer({ ...turn, mode: "ONLINE_MULTIPLAYER" }), false);
});

test("a bar entry hits a blot, then the same checker joins a stack", () => {
  const before = position();
  before.bar_counts = { BLACK: 2, WHITE: 1 };
  before.points[2] = {owner: "WHITE", checker_count: 1};
  before.points[6] = {owner: "BLACK", checker_count: 3};
  const original = structuredClone(before);
  const [first, second] = planTurn(before, black([null, 3], [3, 7]));
  assert.equal(computePipCount(first.before, "WHITE"), 28);
  assert.equal(computePipCount(first.after, "WHITE"), 50);
  assert.equal(computePipCount(first.before, "BLACK") - computePipCount(first.after, "BLACK"), 3);
  assert.equal(computePipCount(second.before, "BLACK") - computePipCount(second.after, "BLACK"), 4);
  assert.deepEqual(before, original);
  assert.deepEqual(first.from, {location: "bar", index: 1});
  assert.deepEqual(first.to, {location: 3, index: 0});
  assert.deepEqual(first.hit, {location: "bar", index: 1});
  assert.deepEqual(first.lifted.bar_counts, { BLACK: 1, WHITE: 1 });
  assert.deepEqual(first.lifted.points[2], {owner: null, checker_count: 0});
  assert.deepEqual(second.before, first.after);
  assert.deepEqual(second.before.bar_counts, { BLACK: 1, WHITE: 2 });
  assert.deepEqual(second.from, first.to);
  assert.deepEqual(second.to, {location: 7, index: 3});
  assert.equal(second.lifted.points[2].owner, null);
  assert.equal(second.after.points[6].checker_count, 4);
  assert.equal(second.hit, null);
});

test("all four moves of doubles land in distinct bear-off slots", () => {
  const before = position();
  before.points[23] = {owner: "BLACK", checker_count: 4};
  before.borne_off_counts.BLACK = 11;
  const frames = planTurn(before, black(...Array(4).fill([24, null])));
  assert.deepEqual(frames.map(f => computePipCount(f.after, "BLACK")), [3, 2, 1, 0]);
  assert.deepEqual(frames.map(f => f.from.index), [3, 2, 1, 0]);
  assert.deepEqual(frames.map(f => f.to.index), [11, 12, 13, 14]);
  assert.equal(frames.at(-1).after.borne_off_counts.BLACK, 15);
});

test("a pass and an inconsistent sequence never play a partial turn", () => {
  const before = position();
  before.points[2] = {owner: "BLACK", checker_count: 1};
  before.points[7] = {owner: "WHITE", checker_count: 2};
  assert.deepEqual(planTurn(before, black()), []);
  assert.deepEqual(planTurn(before, black([3, 4], [4, 8])), []);
  assert.equal(before.points[2].checker_count, 1);
});

test("each tap can start from the end of a pending move without changing its frames", () => {
  const before = position();
  before.points[23] = {owner: "WHITE", checker_count: 2};
  const tap = (board, from, to) => planTurn(board, {
    player: "WHITE",
    moves: [{from_point: from, to_point: to, from_bar: false, to_borne_off: false}],
  })[0];
  const first = tap(before, 24, 18);
  const second = tap(first.after, 18, 15);
  assert.deepEqual(first.from, {location: 24, index: 1});
  assert.deepEqual(second.from, first.to);
  assert.equal(first.lifted.points[23].checker_count, 1);
  assert.equal(first.lifted.points[17].checker_count, 0);
  assert.equal(first.after.points[17].checker_count, 1);
  assert.equal(second.lifted.points[17].checker_count, 0);
  assert.equal(second.after.points[14].checker_count, 1);
  assert.equal(before.points[23].checker_count, 2);
});

test("top-row moves dip and bottom-row moves rise in either direction, even for uneven stacks", () => {
  for (const [x1, x2] of [[240, 480], [480, 240]]) {
    for (const endY of [90, 210]) {
      const far = checkerPath({x: x1, y: 90}, {x: x2, y: endY}, 360);
      const near = checkerPath({x: x1, y: 630}, {x: x2, y: 720 - endY}, 360);
      assert.equal(far(0).x, x1);
      assert.equal(far(0).y, 90);
      assert.equal(far(1).x, x2);
      assert.equal(far(1).y, endY);
      for (const t of [.25, .5, .75]) {
        const {x, y, ease} = far(t);
        assert.ok(y > 90 + (endY - 90) * ease);
        assert.equal(near(t).x, x);
        assert.equal(near(t).y + y, 720);
      }
    }
  }
});

test("crossovers curve sideways and stop on the exact destination", () => {
  const path = checkerPath({x: 160, y: 90}, {x: 160, y: 630}, 360);
  assert.ok(path(.5).x > 160);
  assert.deepEqual(path(1), {x: 160, y: 630, ease: 1, lift: 0});
});

test("Undo retraces each arc including crossovers and uneven stacks", () => {
  for (const [from, to] of [
    [{ x: 320, y: 95 }, { x: 510, y: 176 }],
    [{ x: 510, y: 600 }, { x: 320, y: 512 }],
    [{ x: 160, y: 90 }, { x: 235, y: 630 }],
  ]) {
    const path = checkerPath(from, to, 360);
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    const play = flightTimeline(distance, false);
    const undo = flightTimeline(distance, false, true);
    for (const fraction of [0, .2, .5, .75, 1]) {
      const elapsed = undo.end * fraction;
      const forward = path(play.sample(play.end - elapsed).checker);
      const backward = path(undo.sample(elapsed).checker);
      assert.deepEqual(backward, forward);
    }
    assert.equal(undo.sample(0).checker, 1);
    assert.equal(undo.sample(undo.end + 120).checker, 0);
  }
});

test("undoing a hit brings the blot off the bar before the attacker returns home", () => {
  const undo = flightTimeline(220, true, true);
  assert.deepEqual(undo.sample(0), {checker: 1, victim: 1});
  assert.equal(undo.sample(160).checker, 1);
  assert.ok(undo.sample(160).victim < 1 && undo.sample(160).victim > 0);
  assert.equal(undo.sample(410).victim, 0);
  assert.ok(undo.sample(410).checker > 0 && undo.sample(410).checker < 1);
  assert.deepEqual(undo.sample(undo.end), {checker: 0, victim: 0});
  assert.deepEqual(undo.sample(undo.end + 120), {checker: 0, victim: 0});
});
