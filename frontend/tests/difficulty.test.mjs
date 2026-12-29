import assert from "node:assert/strict";
import test from "node:test";
import { loadDifficulty, saveDifficulty } from "../app/lib/difficulty.ts";

test("computer level remembers the latest choice and ignores unknown saved values", (t) => {
  const values = new Map();
  globalThis.window = { localStorage: {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, val) => values.set(key, val),
  } };
  t.after(() => { delete globalThis.window; });
  assert.equal(loadDifficulty(), "BEGINNER");
  for (const level of ["EXPERT", "INTERMEDIATE", "ADVANCED", "BEGINNER"]) {
    saveDifficulty(level);
    assert.equal(loadDifficulty(), level);
  }
  saveDifficulty("obsolete");
  assert.equal(loadDifficulty(), "BEGINNER");
});

test("blocked storage never prevents starting a computer game", (t) => {
  globalThis.window = { get localStorage() { throw new Error("Unavailable"); } };
  t.after(() => { delete globalThis.window; });
  saveDifficulty("EXPERT");
  assert.equal(loadDifficulty(), "BEGINNER");
});
