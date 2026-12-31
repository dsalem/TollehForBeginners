type Point = { x: number; y: number };
type Path = { from: Point; to: Point };
type Label = Point & { text: string; width: number };

const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
export const labelHeight = 42;

// Keep step numbers in play order even when doubles use the same path
// several times, e.g. 13/8, 8/3, 13/8, 8/3.
export function reviewArrows(paths: (Path | null)[], middleY: number) {
  const groups: (Path & { steps: number[] })[] = [];
  paths.forEach((path, index) => {
    if (!path) return;
    const match = groups.find(g => same(g.from, path.from) && same(g.to, path.to));
    if (match) match.steps.push(index + 1);
    else groups.push({ ...path, steps: [index + 1] });
  });

  // Give short paths first choice of label position. Longer paths have
  // more space to shift the number without covering the arrowhead.
  const length = ({ from, to }: Path) => Math.hypot(to.x - from.x, to.y - from.y);
  groups.sort((a, b) => length(a) - length(b));
  const labels: Label[] = [];
  return groups.map(({ from, to, steps }) => {
    const text = steps.length > 2 && steps.at(-1)! - steps[0] === steps.length - 1
      ? steps[0] + "–" + steps.at(-1) : steps.join(",");
    const width = labelHeight + 10 * (text.length - 1);
    const crosses = (from.y < middleY) !== (to.y < middleY);
    // Bow toward the playfield, away from the rail numbers. Keep labels
    // near the start of cross-board moves, before paths can intersect.
    const lift = Math.min(125, 32 + Math.abs(to.x - from.x) * 0.22);
    const cx = (from.x + to.x) / 2 + (crosses ? 80 : 0);
    const cy = (from.y + to.y) / 2 + (crosses ? 0 : from.y < middleY ? 2 * lift : -2 * lift);
    const at = (t: number): Label => {
      const s = 1 - t;
      return {
        x: s * s * from.x + 2 * s * t * cx + t * t * to.x,
        y: s * s * from.y + 2 * s * t * cy + t * t * to.y,
        width, text,
      };
    };
    const slots = crosses ? [0.2, 0.34, 0.66, 0.8] : [0.5, 0.35, 0.65, 0.25, 0.75, 0.18, 0.82];
    const label = slots.map(at).find(p => labels.every(q => {
      const gap = Math.abs(q.x - p.x) - (p.width + q.width) / 2 + labelHeight;
      return Math.hypot(Math.max(0, gap), q.y - p.y) > labelHeight + 3;
    })) ?? at(slots[0]);
    labels.push(label);
    return { from, to, cx, cy, label };
  });
}
