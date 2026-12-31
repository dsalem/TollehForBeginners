import test from "node:test";
import assert from "node:assert/strict";
import { labelHeight, reviewArrows } from "../app/lib/reviewArrows.ts";

const top = x => ({ x, y: 84 });
const bottom = x => ({ x, y: 638 });

test("doubles use one path per checker route without losing step order", () => {
  const first = { from: top(162), to: bottom(471) };
  const second = { from: bottom(471), to: bottom(922) };
  const arrows = reviewArrows([first, second, first, second], 360);
  assert.equal(arrows.length, 2);
  assert.equal(arrows.find(a => a.from === first.from).label.text, "1,3");
  assert.equal(arrows.find(a => a.from === second.from).label.text, "2,4");
  assert.equal(reviewArrows(Array(4).fill(first), 360)[0].label.text, "1–4");
});

test("step numbers stay separate on shared points and crossovers", () => {
  const cases = [
    [{ from: top(162), to: top(239) }, { from: top(162), to: top(316) }],
    [{ from: bottom(316), to: bottom(471) }, { from: bottom(394), to: bottom(471) }],
    [162, 239, 316, 394].map(x => ({ from: top(x), to: bottom(632 - x) })),
    [999, 1076].map(x => ({ from: { x: 622, y: 389 }, to: top(x) })),
  ];
  for (const paths of cases) {
    const arrows = reviewArrows(paths, 360);
    for (const { label: a } of arrows) {
      assert.ok(a.y > 84 && a.y < 638);
      for (const { label: b } of arrows) {
        if (a !== b) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > labelHeight);
      }
    }
  }
});
