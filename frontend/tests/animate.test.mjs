import assert from "node:assert/strict";
import test from "node:test";
import { animate } from "../app/lib/animate.ts";

function mockFrames(t) {
  const pending = new Map();
  let id = 0;
  t.mock.method(performance, "now", () => 0);
  globalThis.requestAnimationFrame = (callback) => {
    pending.set(++id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = (handle) => pending.delete(handle);
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  return (time) => {
    const callbacks = [...pending.values()];
    pending.clear();
    for (const callback of callbacks) callback(time);
  };
}

test("speed changes affect only the remaining motion and the checker lands once", (t) => {
  const frame = mockFrames(t);
  const elapsed = [];
  let speed = 1;
  const done = t.mock.fn();
  animate(100, (ms) => elapsed.push(ms), done, () => speed);

  frame(20);
  speed = 3;
  frame(20);
  frame(30);
  speed = 1;
  frame(40);
  assert.deepEqual(elapsed, [0, 20, 20, 50, 60]);
  assert.equal(done.mock.callCount(), 0);

  speed = 3;
  frame(60);
  frame(100);
  assert.deepEqual(elapsed, [0, 20, 20, 50, 60, 100]);
  assert.equal(done.mock.callCount(), 1);
});

test("cancelling an animation stops frames without landing the checker", (t) => {
  const frame = mockFrames(t);
  const elapsed = [];
  const done = t.mock.fn();
  const cancel = animate(100, (ms) => elapsed.push(ms), done);
  frame(20);
  cancel();
  frame(100);
  assert.deepEqual(elapsed, [0, 20]);
  assert.equal(done.mock.callCount(), 0);
});
