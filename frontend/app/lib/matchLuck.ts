import type { PlayerColor } from "./boardAdapter";

export type Chances = { before: number; best: number; played: number };
export type MatchLuck = {
  method: "gnu" | "basic";
  basis: "game" | "match";
  turns: Chances[];
  games: number;
  drops: number;
};

export function impact(turn: Chances) {
  return {
    dice: 100 * (turn.best - turn.before),
    cost: 100 * Math.max(0, turn.best - turn.played),
  };
}

// Round only after summing. Use the displayed values for the differences so
// the comparison can be reproduced directly from the table.
function rounded(points: number) {
  return (Math.sign(points) * Math.round(Math.abs(points) * 10)) / 10 || 0;
}

export function signedPoints(value: number) {
  const points = rounded(value);
  return (points < 0 ? "−" : points > 0 ? "+" : "") + Math.abs(points).toFixed(1);
}

function side() {
  return { dice: 0, cost: 0, biggestCost: -1, turns: 0 };
}

export function compareLuck(
  turns: Chances[],
  history: { player: PlayerColor }[],
  winner: PlayerColor,
) {
  if (!turns.length || history.length !== turns.length) return null;
  const sides = { WHITE: side(), BLACK: side() };
  let swing = -1;
  for (const [index, turn] of turns.entries()) {
    if (
      ![turn.before, turn.best, turn.played].every((p) => p >= 0 && p <= 1 && Number.isFinite(p))
    ) {
      return null;
    }
    const player = sides[history[index].player];
    const { dice, cost } = impact(turn);
    player.dice += dice;
    player.cost += cost;
    player.turns++;
    if (rounded(dice) && (swing < 0 || Math.abs(dice) > Math.abs(impact(turns[swing]).dice))) {
      swing = index;
    }
    const previous = player.biggestCost;
    if (rounded(cost) && (previous < 0 || cost > impact(turns[previous]).cost)) {
      player.biggestCost = index;
    }
  }
  for (const stats of Object.values(sides)) {
    stats.dice = rounded(stats.dice);
    stats.cost = rounded(stats.cost);
  }
  const loser = winner === "WHITE" ? "BLACK" : "WHITE";
  const diceEdge = rounded(sides[winner].dice - sides[loser].dice);
  const playEdge = rounded(sides[loser].cost - sides[winner].cost);
  // Positive means the winner benefited. Don't attribute a result to a
  // factor when the estimates, taken together, actually favor the loser.
  const factor =
    rounded(diceEdge + playEdge) <= 0
      ? "unclear"
      : Math.abs(diceEdge) === Math.abs(playEdge)
        ? "equal"
        : Math.abs(diceEdge) > Math.abs(playEdge)
          ? "dice"
          : "moves";
  return {
    sides,
    swing,
    factor,
    luckier: diceEdge === 0 ? null : diceEdge > 0 ? winner : loser,
    diceGap: Math.abs(diceEdge),
    betterPlay: playEdge === 0 ? null : playEdge > 0 ? winner : loser,
    playGap: Math.abs(playEdge),
  };
}
