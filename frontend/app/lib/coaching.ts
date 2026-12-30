import type { BoardState, PlayerColor } from "./boardAdapter";
import type { Chances } from "./matchLuck";

export type HitRisk = {
  contact: boolean;
  hit_count: number;
  total: number;
  points: { point: number; count: number }[];
};

export function hitChance(risk: HitRisk) {
  return Math.round((100 * risk.hit_count) / risk.total) + "%";
}

// A made point can't block checkers that have already passed it.
export function canBlockOpponent(board: BoardState, player: PlayerColor, index: number) {
  const other = player === "WHITE" ? "BLACK" : "WHITE";
  return board.bar_counts[other] > 0 || board.points.some((point, i) =>
    point.owner === other && (other === "BLACK" ? i < index : i > index));
}

export function hitLesson(played: HitRisk, best: HitRisk) {
  if (played.hit_count === best.hit_count) return null;
  if (played.hit_count < best.hit_count)
    return `The suggested play allows a hit on ${best.hit_count} of 36 rolls (${hitChance(best)}), up from ${played.hit_count} (${hitChance(played)}). A safer move isn’t always stronger.`;
  return `Your opponent could hit on ${played.hit_count} of ${played.total} rolls (${hitChance(played)}). ` +
    (best.hit_count
      ? `The suggested play cuts that to ${best.hit_count} (${hitChance(best)}).`
      : "The suggested play leaves no shot.");
}

export type GameResult = {
  game_number: number;
  game_winner: PlayerColor;
  points_won: number;
  score_before: Record<PlayerColor, number>;
  score_after: Record<PlayerColor, number>;
  cube_value: number;
  reason: "single" | "gammon" | "backgammon" | "pass" | "resignation";
};

export function gameLabel(game: GameResult) {
  if (game.reason === "pass") return "Cube passed";
  if (game.reason === "resignation") return game.points_won > game.cube_value ? "Gammon resigned" : "Resignation";
  return game.reason[0].toUpperCase() + game.reason.slice(1);
}

// opening_turns counts rolls, including rolls exposed before a resignation.
// Use the game's number on the last checker turn instead of indexing by rolls.
export function atGameBreak(game: {
  winner: PlayerColor | null;
  opening_turns?: number[];
  move_history: { game_number?: number }[];
}, last?: GameResult) {
  return !!last && !game.winner && game.opening_turns?.length === last.game_number + 1 &&
    (game.move_history.at(-1)?.game_number ?? 0) <= last.game_number;
}

// Praise a concrete change to the position. Never credit an automatic move
// or imply the player made the engine's preferred move when it was a near tie.
export function goodPlay(grade: {
  classification: string;
  choice_count?: number | null;
  explanation?: { best_reasons: string[] } | null;
} | null) {
  if (grade?.classification !== "GOOD" || (grade.choice_count ?? 0) < 2) return null;
  return grade.explanation?.best_reasons[0] ?? null;
}

export type WinPoint = { index: number; before: number; after: number; game: number };

// The server reports chances from the mover's perspective, even for passes.
// Keep a single perspective and split the curve at each new game.
export function winSeries(turns: Chances[], history: {player: PlayerColor; game_number?: number}[],
  first: PlayerColor, openings: number[] = []): WinPoint[] {
  if (turns.length !== history.length) return [];
  let game = 1;
  const starts = new Set(openings);
  return turns.map((turn, index) => {
    if (index > 0 && starts.has(index)) game++;
    const row = history[index];
    const chance = (p: number) => row.player === first ? p : 1 - p;
    return { index, before: chance(turn.before), after: chance(turn.played), game: row.game_number ?? game };
  });
}
