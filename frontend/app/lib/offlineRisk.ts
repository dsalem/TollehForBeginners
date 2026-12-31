import type { BoardState, PlayerColor } from "./boardAdapter";
import type { HitRisk } from "./coaching";
import { other } from "./offlineRules.ts";

// As in backend/app/shots.py, search for hits without building a full board
// and move list at every branch. One bit per point covers all reachable blots.
function search(row: Int8Array, dice: number[], depth = 0): { used: number; hits: number } {
  let furthest = 25;
  while (furthest && row[furthest] <= 0) furthest--;
  const first = furthest === 25 ? 25 : 1;
  let used = 0;
  let hits = 0;
  for (let from = furthest; from >= first; from--) {
    if (row[from] <= 0) continue;
    const to = from - dice[depth];
    const before = to > 0 ? row[to] : 0;
    if (before <= -2) continue;
    if (to <= 0 && (furthest > 6 || (to < 0 && from !== furthest))) continue;

    let hit = before === -1 ? 1 << to : 0;
    let count = 1;
    if (depth + 1 < dice.length) {
      row[from]--;
      if (to > 0) row[to] = hit ? 1 : before + 1;
      const later = search(row, dice, depth + 1);
      row[from]++;
      if (to > 0) row[to] = before;
      count += later.used;
      hit |= later.hits;
    }
    // Discard hits that require playing fewer dice than legally possible.
    if (count > used) {
      used = count;
      hits = hit;
    } else if (count === used) {
      hits |= hit;
    }
  }
  return { used, hits };
}

/** Risk to the player who just moved, including on a partially drafted turn. */
export function offlineRisk(board: BoardState, player: PlayerColor): HitRisk {
  const attacker = other(player);
  // Normalize so attackers always travel from the bar at 25 down to zero.
  const row = new Int8Array(26);
  const point = (i: number) => attacker === "WHITE" ? i : 25 - i;
  row[25] = board.bar_counts[attacker];
  let back = row[25] ? 25 : 0;
  for (let i = 1; i <= 24; i++) {
    const p = board.points[point(i) - 1];
    row[i] = p.owner === attacker ? p.checker_count : -p.checker_count;
    if (row[i] > 0) back = Math.max(back, i);
  }

  const targets: number[] = [];
  let contact = back > 0 && board.bar_counts[player] > 0;
  for (let i = 1; i < back; i++) {
    if (row[i] < 0) contact = true;
    if (row[i] === -1) targets.push(i);
  }
  if (!targets.length) return { contact, hit_count: 0, points: [], total: 36 };

  let hit_count = 0;
  const counts = new Uint8Array(25);
  for (let high = 1; high <= 6; high++) {
    for (let low = 1; low <= high; low++) {
      const doubles = high === low;
      const play = search(row, doubles ? [high, high, high, high] : [high, low]);
      let hits = play.hits;
      if (!doubles) {
        const alternate = search(row, [low, high]);
        // If both orders allow just one move, only the higher die counts.
        if (alternate.used > play.used) hits = alternate.hits;
        else if (alternate.used === 2) hits |= alternate.hits;
      }
      if (!hits) continue;
      const weight = doubles ? 1 : 2;
      hit_count += weight;
      for (const i of targets) {
        if (hits & (1 << i)) counts[i] += weight;
      }
    }
  }
  const points = targets.filter(i => counts[i]).map(i => ({ point: point(i), count: counts[i] }));
  return { contact, hit_count, points, total: 36 };
}
