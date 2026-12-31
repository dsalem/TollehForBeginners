import assert from "node:assert/strict";
import test from "node:test";
import { candidateTurn, preserveResults, rolloutSummary, rolloutVerdict } from "../app/lib/rollouts.ts";
import { createReviewTracker } from "../app/lib/reviewTracker.ts";

const quick = { index: 2, full: false, state: "done", result: { trials: 216 } };
const running = { index: 2, full: true, state: "running", result: null };
const done = { index: 2, full: true, state: "done", result: { trials: 1296 } };

test("same dice and player are used to replay bar entries and bear-offs without changing the original", () => {
  const original = { player: "BLACK", dice_roll: { die_1: 3, die_2: 1 }, moves: [] };
  const replay = candidateTurn(original, { moves: [[null, 3], [3, 4]] });
  assert.deepEqual(replay, {
    ...original, moves: [
      { player: "BLACK", from_point: null, to_point: 3, from_bar: true, to_borne_off: false },
      { player: "BLACK", from_point: 3, to_point: 4, from_bar: false, to_borne_off: false },
    ],
  });
  assert.equal(candidateTurn(original, { moves: [[24, null]] }).moves[0].to_borne_off, true);
  assert.deepEqual(original.moves, []);
});

test("uncertainty is assessed per comparison, even when the third candidate has a wider margin", () => {
  const first = { played: false, close: true };
  const second = { played: false, close: false };
  const verdict = (...candidates) => rolloutVerdict({ candidates });
  assert.equal(verdict(first, { ...second, played: true }), "A stronger play emerged");
  assert.equal(verdict({ ...first, played: true }, second), "Played the top choice");
  assert.equal(verdict(first, second, { played: true, close: true }), "Too close to call");
  assert.equal(verdict({ ...first, played: true }, second, first), "Too close to call");
});

test("progress skips forced plays and distinguishes failed jobs", () => {
  const forced = { state: "forced" };
  assert.equal(rolloutSummary({ turns: [forced, done] }), "1 rollout ready");
  assert.equal(rolloutSummary({ turns: [forced, done, running] }), "Analyzing · 1 of 2 ready");
  assert.match(rolloutSummary({ turns: [done, { state: "failed" }] }), /Retry available/);
});

test("an upgrade keeps the first result visible and expiry leaves the completed report intact", () => {
  const pending = preserveResults({ turns: [quick] }, { turns: [running] });
  assert.deepEqual(pending.turns, [{ ...running, result: quick.result }]);
  const longer = preserveResults(pending, { turns: [done] });
  assert.deepEqual(longer.turns, [done]);
  assert.deepEqual(preserveResults(longer, { turns: [] }), longer);
  assert.deepEqual(preserveResults(longer, { turns: [quick] }), longer);
});

test("the first game finishes and saves after the player navigates away and opens another match", async t => {
  const results = new Map();
  const first = Promise.withResolvers();
  const tracker = createReviewTracker({ cacheRollouts: (id, data) => results.set(id, data) },
    async path => path === "/games/a/rollouts" ? first.promise : { turns: [quick] });
  t.after(() => tracker.stop());
  const a = tracker.review("a");
  let renders = 0;
  const unsubscribe = a.subscribe(() => renders++);
  const refresh = a.refresh();
  unsubscribe();
  await tracker.review("b").refresh();
  first.resolve({ turns: [done] });
  await refresh;
  assert.equal(renders, 1);
  assert.deepEqual(results.get("a"), { turns: [done] });
  assert.deepEqual(results.get("b"), { turns: [quick] });
  assert.deepEqual(tracker.review("a").read().report, results.get("a"));
});

test("a stale poll and duplicate click cannot undo a manual upgrade", async t => {
  const poll = Promise.withResolvers(), upgrade = Promise.withResolvers();
  const calls = [], saved = [];
  const tracker = createReviewTracker({ cacheRollouts: (id, data) => saved.push(data) }, (path, init) => {
    calls.push([path, init?.method]);
    return init ? upgrade.promise : poll.promise;
  });
  t.after(() => tracker.stop());
  const a = tracker.review("a", { turns: [quick] });
  const before = a.refresh();
  const after = a.refresh(2);
  await a.refresh(2);
  assert.equal(a.read().saving, 2);
  upgrade.resolve({ turns: [running] });
  await after;
  poll.resolve({ turns: [quick] });
  await before;
  assert.deepEqual(calls, [["/games/a/rollouts", undefined], ["/games/a/rollouts/2", "POST"]]);
  assert.deepEqual(saved, [{ turns: [{ ...running, result: quick.result }] }]);
  assert.deepEqual(a.read().report, saved[0]);
});

test("a failed upgrade keeps the cached comparison and permits retry", async t => {
  let attempt = 0;
  const tracker = createReviewTracker({ cacheRollouts: async () => { throw Error("quota"); } }, async () => {
    if (!attempt++) throw Object.assign(Error("busy"), { status: 429 });
    return { turns: [done] };
  });
  t.after(() => tracker.stop());
  const a = tracker.review("a", { turns: [quick] });
  await a.refresh(2);
  assert.match(a.read().error, /queue is full/);
  assert.equal(a.read().saving, undefined);
  assert.deepEqual(a.read().report.turns, [quick]);
  await a.refresh(2);
  assert.equal(a.read().error, undefined);
  assert.equal(a.read().cacheFailed, true);
  assert.deepEqual(a.read().report.turns, [done]);
});

test("removing a match prevents in-flight work from writing it back", async () => {
  const saved = [];
  const tracker = createReviewTracker({ cacheRollouts: (id, data) => saved.push(data) }, async () => ({ turns: [done] }));
  const before = tracker.review("a").refresh();
  tracker.forget("a");
  await before;
  assert.equal(saved.length, 0);
  assert.equal(tracker.review("a").read().report, undefined);
});
