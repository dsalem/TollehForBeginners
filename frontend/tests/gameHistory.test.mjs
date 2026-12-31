import assert from "node:assert/strict";
import test from "node:test";
import { createGameHistory } from "../app/lib/gameHistory.ts";
import { advanceOffline, startOffline } from "../app/lib/offlineMatch.ts";
import { legalTurns } from "../app/lib/offlineRules.ts";

// Node has no IndexedDB. Model the store's serialized transactions, key order,
// structured clones, and a quota failure at commit (after the requests ran).
function storage(t) {
  const state = { rows: new Map(), abort: false };
  let queue = Promise.resolve(), next = 1;
  globalThis.indexedDB = {
    open() {
      const request = { result: { transaction, close() {} } };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
  t.after(() => { delete globalThis.indexedDB; });
  function transaction() {
    const jobs = [];
    let rows;
    function request(run) {
      const req = {};
      jobs.push(() => {
        req.result = structuredClone(run());
        req.onsuccess?.();
      });
      return req;
    }
    const scoped = key => [...rows.values()].filter(row => row.scope === key);
    const store = {
      index: name => name === "match" ? {
        get: ([scope, id]) => request(() => scoped(scope).find(row => row.record?.game?.game_id === id)),
      } : {
        getAll: scope => request(() => scoped(scope)),
        getAllKeys: scope => request(() => scoped(scope).map(row => row.id)),
      },
      add: row => request(() => {
        const id = next++;
        rows.set(id, structuredClone({ ...row, id }));
        return id;
      }),
      put: row => request(() => { rows.set(row.id, structuredClone(row)); return row.id; }),
      delete: id => request(() => rows.delete(id)),
    };
    const tx = { objectStore: () => store };
    queue = queue.then(() => {
      rows = new Map(state.rows);
      try {
        while (jobs.length) jobs.shift()();
        if (state.abort) throw Error("Storage quota exceeded");
        state.rows = rows;
        tx.oncomplete();
      } catch (error) {
        tx.error = error;
        tx.onabort();
      }
    });
    return tx;
  }
  return state;
}

function finished() {
  const dice = [6, 1];
  const start = startOffline("LOCAL", 1, "BEGINNER", () => dice.shift());
  const [turn] = legalTurns(start.board_state, start.current_turn, start.current_dice_roll);
  const moved = advanceOffline(start, { type: "move", moves: turn.moves });
  const offered = advanceOffline(moved, { type: "resign", multiplier: 1 });
  return advanceOffline(offered, { type: "answerResignation", accept: true });
}

test("a completed offline game reopens with the full review, not a live reference", async t => {
  storage(t);
  const history = createGameHistory("api");
  const game = finished();
  await history.save({ ...game, winner: null }, null);
  assert.deepEqual(await history.list(), []);
  await history.save(game, null);
  const [saved] = await createGameHistory("api").list();
  assert.deepEqual(saved.game, game);
  assert.equal(saved.color, null);
  saved.game.move_history[0].board_before.points.length = 0;
  assert.deepEqual((await history.list())[0].game, game);
});

test("replay keeps public player info and the finished dice receipt without session data", async t => {
  const db = storage(t);
  const history = createGameHistory("api", "alice");
  const game = finished();
  delete game.offline;
  const player = { username: "Alice", id: "alice", rating: 1500 };
  const proof = { version: 1, commitment: "c", client_seed: "d", server_seed: "s", openings: [0] };
  await history.save({
    ...game, mode: "ONLINE_MULTIPLAYER", dice_proof: proof, player_id: "private-seat",
    token: "private-token", players: { WHITE: { ...player, session: "private-session" } },
  }, "WHITE");
  const [saved] = await history.list();
  assert.deepEqual(saved.game.players, { WHITE: player });
  assert.deepEqual(saved.game.dice_proof, proof);
  assert.equal(saved.color, "WHITE");
  assert.doesNotMatch(JSON.stringify([...db.rows.values()]), /private-/);
});

test("concurrent saves deduplicate and trim only the current server and account", async t => {
  storage(t);
  const game = finished();
  const history = createGameHistory("api", "guest");
  const guest = createGameHistory("api");
  const other = createGameHistory("api2", "guest");
  await guest.save(game, null);
  await other.save(game, null);
  await history.save(game, null);
  const games = Array.from({ length: 24 }, (_, i) => ({ ...game, game_id: String(i) }));
  await Promise.all(games.flatMap(g => [history.save(g, null), history.save(g, null)]));
  const expected = games.slice(-20).reverse().map(g => g.game_id);
  assert.deepEqual((await history.list()).map(r => r.game.game_id), expected);
  assert.deepEqual((await guest.list())[0].game, game);
  assert.deepEqual((await other.list())[0].game, game);
});

test("an updated grade and a parallel rollout preserve each other and original ordering", async t => {
  storage(t);
  const a = createGameHistory("api"), b = createGameHistory("api");
  const game = finished();
  await a.save(game, null);
  const [{ savedAt }] = await a.list();
  await b.save({ ...game, game_id: "second" }, null);
  const rollouts = { turns: [{ index: 0, state: "done", full: true, result: { trials: 1296 } }] };
  const updated = { ...game, post_move_analysis: game.move_history[0].analysis_result };
  await Promise.all([b.cacheRollouts(game.game_id, rollouts), a.save(updated, null)]);
  const rows = await a.list();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1], { game: updated, color: null, rollouts, savedAt });
  // A late reply in the other tab must not replace the deeper report.
  await a.cacheRollouts(game.game_id, { turns: [{ index: 0, state: "done", full: false, result: { trials: 216 } }] });
  assert.deepEqual((await b.list())[1].rollouts, rollouts);
  await a.remove(game.game_id);
  await b.cacheRollouts(game.game_id, rollouts);
  assert.deepEqual(await a.list(), [rows[0]]);
});

test("a damaged snapshot cannot hide other matches and can be replaced", async t => {
  const db = storage(t);
  const history = createGameHistory("api");
  const game = finished();
  await history.save(game, null);
  await history.save({ ...game, game_id: "second" }, null);
  db.rows.get(1).record.game.move_history[0].board_before = null;
  assert.deepEqual((await history.list()).map(row => row.game.game_id), ["second"]);
  await history.save(game, null);
  assert.deepEqual((await history.list())[1].game, game);
});

test("disabled storage and aborted transactions reject without destroying previous data", async t => {
  const db = storage(t);
  const history = createGameHistory("api");
  const game = finished();
  await history.save(game, null);
  const before = await history.list();
  db.abort = true;
  await assert.rejects(history.remove(game.game_id), /quota/);
  await assert.rejects(history.cacheRollouts(game.game_id, { turns: [] }), /quota/);
  await assert.rejects(history.save({ ...game, game_id: "next" }, null), /quota/);
  db.abort = false;
  assert.deepEqual(await history.list(), before);
  globalThis.indexedDB.open = () => { throw Error("Disabled"); };
  await assert.rejects(history.list(), /Disabled/);
  await assert.rejects(history.save(game, null), /Disabled/);
  await history.save({ ...game, winner: null }, null);
});
