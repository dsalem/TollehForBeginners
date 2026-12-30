import test from "node:test";
import assert from "node:assert/strict";
import { diceRecord } from "../app/lib/diceRecord.ts";

const start = { commitment: "aa".repeat(32), client_seed: "bb".repeat(32) };
const proof = { ...start, server_seed: null, version: 1, openings: [0] };
const end = { ...proof, server_seed: "cc".repeat(32) };
const opening = { player: "WHITE", dice_roll: { die_1: 5, die_2: 2 }, opening: true };
const next = { player: "BLACK", dice_roll: { die_1: 1, die_2: 1 }, opening: false };

test("do not verify a match using an unobserved starting commitment", () => {
  assert.equal(diceRecord("api").observe("match", end, [opening], true), null);
});

test("restore an earlier async invite and retain each match's first receipt", (t) => {
  const data = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => data.get(k),
      setItem: (k, v) => data.set(k, v),
    },
  };
  t.after(() => { delete globalThis.window; });
  const first = diceRecord("api");
  first.rememberHost("ABC123", start);
  first.pin("local", start);
  first.observe("local", proof, [opening], false);
  const combined = { ...proof, client_seed: start.client_seed + ":" + "ef".repeat(32) };
  const later = diceRecord("api");
  later.restoreHost("ABC123", "async", combined.client_seed);
  assert.equal(later.observe("async", combined, [opening], false).failed, false);
  assert.equal(later.observe("local", proof, [], false).rolls.length, 1);
  later.restoreHost("UNKNOWN", "other", combined.client_seed);
  assert.equal(later.observe("other", combined, [], false), null);
  const third = diceRecord("api");
  third.restoreHost("ABC123", "async", "replaced:seed");
  assert.equal(third.observe("async", combined, [opening], false).failed, false);
});

test("persist the original device receipt across retries and reloads", (t) => {
  const data = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => data.get(k),
      setItem: (k, v) => data.set(k, v),
    },
  };
  t.after(() => {
    delete globalThis.window;
  });
  const a = diceRecord("api");
  a.pin("match", start);
  a.observe("match", proof, [opening], false);
  a.observe("match", proof, [opening, next], false);
  const b = diceRecord("api");
  b.pin("match", { ...start, commitment: "replacement" });
  assert.equal(b.observe("match", proof, [opening], false).rolls.length, 2);
  assert.equal(b.observe("match", end, [opening, next], true).failed, false);
  assert.equal(b.observe("match", end, [opening], true).failed, true);
  assert.equal(a.observe("other-match", end, [opening], true), null);
});

test("flag changed rolls, substituted inputs, early reveals and disagreeing logs permanently", () => {
  for (const [claim, turns, consistent = true] of [
    [proof, [{ ...opening, player: "BLACK" }]],
    [proof, [{ ...opening, opening: false }]],
    [proof, [{ ...opening, dice_roll: next.dice_roll }]],
    [{ ...proof, client_seed: "dd".repeat(32) }, [opening]],
    [{ ...proof, commitment: "dd".repeat(32) }, [opening]],
    [end, [opening]],
    [null, [opening]],
    [proof, [opening], false],
  ]) {
    const record = diceRecord("api");
    record.pin("match", start);
    assert.equal(record.observe("match", proof, [opening], false).failed, false);
    assert.equal(record.observe("match", claim, turns, false, consistent).failed, true);
    assert.equal(record.observe("match", end, [opening, next], true).failed, true);
  }
});
