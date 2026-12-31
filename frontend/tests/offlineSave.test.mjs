import assert from "node:assert/strict";
import test from "node:test";
import { advanceOffline, startOffline } from "../app/lib/offlineMatch.ts";
import { legalTurns } from "../app/lib/offlineRules.ts";
import { offlineSave } from "../app/lib/offlineSave.ts";
import { matchStorage } from "../app/lib/savedMatch.ts";

function setup(t) {
  const items = new Map();
  globalThis.window = {
    localStorage: {
      getItem: key => items.get(key) ?? null,
      setItem: (key, value) => items.set(key, value),
      removeItem: key => items.delete(key),
    },
  };
  t.after(() => { delete globalThis.window; });
}

function start(mode = "LOCAL") {
  const dice = [6, 1];
  return startOffline(mode, 1, "EXPERT", () => dice.shift());
}

for (const mode of ["LOCAL", "VS_COMPUTER"]) {
  test(`${mode} restores the opening, completed turn and pending roll without rerolling`, t => {
    setup(t);
    assert.equal(offlineSave.load(), null);
    const game = start(mode);
    assert.ok(offlineSave.commit(game));
    assert.deepEqual(offlineSave.load(), game);
    const [play] = legalTurns(game.board_state, game.current_turn, game.current_dice_roll);
    const moved = advanceOffline(game, { type: "move", moves: play.moves });
    assert.ok(offlineSave.commit(moved));
    const computer = mode === "VS_COMPUTER";
    const pending = advanceOffline(moved, { type: computer ? "computer" : "roll" }, () => 3);
    assert.ok(offlineSave.commit(pending));
    const resumed = offlineSave.load();
    assert.deepEqual(resumed, pending);
    assert.deepEqual(resumed.current_dice_roll, { die_1: 3, die_2: 3 });
    const [next] = legalTurns(resumed.board_state, resumed.current_turn, resumed.current_dice_roll);
    const action = computer ? { type: "computer" } : { type: "move", moves: next.moves };
    assert.ok(offlineSave.commit(advanceOffline(resumed, action, assert.fail)));
    assert.deepEqual(offlineSave.load().turn_history[1].dice_roll, resumed.current_dice_roll);
  });
}

test("compact saves rebuild review boards across a game break without duplicating snapshots", t => {
  setup(t);
  const dice = [6, 4, 1, 5];
  const draw = () => dice.shift();
  let game = startOffline("LOCAL", 3, "BEGINNER", draw);
  function play() {
    assert.equal(game.turn_number, game.turn_history.length + 1);
    const [turn] = legalTurns(game.board_state, game.current_turn, game.current_dice_roll);
    return { type: "move", moves: turn.moves };
  }
  assert.ok(offlineSave.commit(game));
  for (const action of [play(), { type: "resign", multiplier: 1 }, { type: "answerResignation", accept: true }]) {
    game = advanceOffline(game, action, draw);
    assert.ok(offlineSave.commit(game));
  }
  game = advanceOffline(game, play());
  assert.ok(offlineSave.commit(game));
  const snapshot = window.localStorage.getItem(offlineSave.key);
  assert.ok(!snapshot.includes('"board_before"') && !snapshot.includes('"board_after"'));
  assert.deepEqual(offlineSave.load(), game);
});

test("a stale tab cannot overwrite a later decision or erase a replacement match", t => {
  setup(t);
  const game = start();
  const offer = advanceOffline(game, { type: "resign", multiplier: 1 });
  const accepted = advanceOffline(offer, { type: "answerResignation", accept: true });
  const declined = advanceOffline(offer, { type: "answerResignation", accept: false });
  assert.ok(offlineSave.commit(game));
  assert.ok(offlineSave.commit(offer));
  assert.ok(offlineSave.commit(declined));
  assert.equal(offlineSave.commit(offer), false);
  assert.equal(offlineSave.commit(accepted), false);
  assert.deepEqual(offlineSave.load(), declined);

  const fresh = start();
  assert.ok(offlineSave.commit(fresh));
  assert.equal(offlineSave.commit(offer), false);
  const newOffer = advanceOffline(fresh, { type: "resign", multiplier: 1 });
  assert.ok(offlineSave.commit(newOffer));
  assert.equal(offlineSave.commit(accepted), false);
  assert.deepEqual(offlineSave.load(), newOffer);
});

test("finishing an offline game removes only that save and preserves the server seat", t => {
  setup(t);
  const server = matchStorage("https://server.example");
  const seat = {
    gameId: "00000000-0000-4000-8000-000000000001",
    online: { playerId: "00000000-0000-4000-8000-000000000002", color: "WHITE", lobbyCode: "GAME12" },
  };
  const game = start();
  assert.ok(offlineSave.commit(game));
  server.save(seat);
  assert.deepEqual(offlineSave.load(), game);
  const offer = advanceOffline(game, { type: "resign", multiplier: 1 });
  assert.ok(offlineSave.commit(offer));
  assert.ok(offlineSave.commit(advanceOffline(offer, { type: "answerResignation", accept: true })));
  assert.equal(window.localStorage.getItem(offlineSave.key), null);
  assert.deepEqual(server.load(), seat);
});

test("corrupt, incompatible or completed snapshots cannot be resumed", t => {
  setup(t);
  const game = start();
  window.localStorage.setItem(offlineSave.key, "{");
  assert.equal(offlineSave.load(), null);
  for (const changes of [
    { offline: { ...game.offline, version: 2 } },
    { offline: { ...game.offline, revision: -1 } },
    { winner: "WHITE" }, { mode: "ONLINE_MULTIPLAYER" }, { match_length: 2 },
    { game_id: "00000000-0000-4000-8000-000000000001" },
    { mode: "VS_COMPUTER", computer_difficulty: null },
    { cube_value: 3 }, { score: { WHITE: -1, BLACK: 0 } },
    { current_dice_roll: { die_1: 7, die_2: 1 } },
    { move_history: [{}] }, { turn_history: { length: 0 } },
    { board_state: { ...game.board_state, bar_counts: { WHITE: 2, BLACK: 0 } } },
  ]) {
    window.localStorage.setItem(offlineSave.key, JSON.stringify({ ...game, ...changes }));
    assert.equal(offlineSave.load(), null, JSON.stringify(changes));
  }
});

test("blocked storage and quota errors report failure without disrupting play", t => {
  setup(t);
  const game = start();
  assert.ok(offlineSave.commit(game));
  window.localStorage.setItem = () => { throw Error("Quota exceeded"); };
  assert.equal(offlineSave.commit(advanceOffline(game, { type: "resign", multiplier: 1 })), false);
  assert.deepEqual(offlineSave.load(), game);
  Object.defineProperty(window, "localStorage", { get() { throw Error("Disabled"); } });
  assert.equal(offlineSave.load(), null);
  assert.equal(offlineSave.commit(game), false);
});
