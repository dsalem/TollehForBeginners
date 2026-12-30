import assert from "node:assert/strict";
import test from "node:test";
import { matchStorage } from "../app/lib/savedMatch.ts";

const first = { gameId: "00000000-0000-4000-8000-000000000001" };
const second = {
  gameId: "00000000-0000-4000-8000-000000000002",
  online: {
    playerId: "00000000-0000-4000-8000-000000000003",
    color: "BLACK",
    lobbyCode: "GAME12",
  },
};

function setup(t) {
  const items = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (key) => items.get(key) ?? null,
      setItem: (key, value) => items.set(key, value),
      removeItem: (key) => items.delete(key),
    },
  };
  t.after(() => { delete globalThis.window; });
  return matchStorage("https://game.example");
}

test("the latest match and online seat survive reload only on the matching API", (t) => {
  const saved = setup(t);
  saved.save(first);
  assert.deepEqual(saved.load(), first);
  saved.save(second);
  assert.deepEqual(matchStorage("https://game.example").load(), second);
  assert.equal(matchStorage("http://localhost:8000").load(), null);
  saved.forget(first.gameId);
  assert.deepEqual(saved.load(), second);
  saved.forget(second.gameId);
  assert.equal(saved.load(), null);
});

test("corrupt match data and incomplete seats are ignored", (t) => {
  const saved = setup(t);
  window.localStorage.setItem(saved.key, "{");
  assert.equal(saved.load(), null);
  saved.save({ gameId: "../lobbies" });
  assert.equal(saved.load(), null);
  saved.save({ ...second, online: { ...second.online, playerId: undefined } });
  assert.equal(saved.load(), null);
});

test("an account match preserves a local save or an older guest seat", (t) => {
  const saved = setup(t);
  saved.save(first);
  saved.save(second, true);
  assert.deepEqual(saved.load(), first);
  saved.forget(first.gameId);
  saved.save(second, true);
  assert.deepEqual(saved.load(), second);
  saved.save({ ...second, gameId: first.gameId }, true);
  assert.deepEqual(saved.load(), second);
});

test("unavailable browser storage does not interrupt play", (t) => {
  const saved = setup(t);
  Object.defineProperty(window, "localStorage", {
    get() { throw new Error("Storage disabled"); },
  });
  saved.save(first);
  assert.equal(saved.load(), null);
  saved.forget(first.gameId);
});
