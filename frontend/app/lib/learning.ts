import type { BoardState, DiceRoll, PlayerColor, TurnMoveResponse } from "./boardAdapter";
import type { CubeDecision } from "./cubeReview";

export const skills = {
  openings: "Opening moves",
  safety: "Protecting checkers",
  hits: "Hitting opportunities",
  bearoff: "Bearing off",
  cube: "Doubling decisions",
};
export type Skill = keyof typeof skills;
export type CheckerSkill = Exclude<Skill, "cube">;

export type Position = {
  board_before: BoardState;
  player: PlayerColor;
  dice_roll: DiceRoll;
  match_length?: number;
  score_before?: Record<PlayerColor, number> | null;
  cube_value?: number | null;
};
type History = Position & {
  analysis_result: {
    best_move: TurnMoveResponse;
    classification: string;
    equity_loss: number;
    choice_count?: number | null;
  } | null;
  move_played: TurnMoveResponse;
};
export type LearningStart = "home" | "daily" | "tutorial" | "practice" | "progress" | Position;

type Score = { total: number; good: number };
type Review = {
  id: string;
  length: number;
  scores: Record<Skill, Score>;
  mistakes: { position: Position; turn: number; skill: CheckerSkill }[];
  cubes: CubeDecision[];
};
type Progress = {
  matches: Review[];
  solved: string[];
  tutorial: number;
};
const key = (userId?: string) => "tolleh_learning_v1:" + (userId ?? "guest");

export function readProgress(userId?: string): Progress {
  try {
    const stored = JSON.parse(window.localStorage.getItem(key(userId)) || "null");
    if (Array.isArray(stored?.matches) && Array.isArray(stored.solved) &&
        stored.matches.every((m: Review) => m?.scores && Array.isArray(m.mistakes) && Array.isArray(m.cubes)))
      return stored;
  } catch { /* Private browsing or corrupt data. */ }
  return { matches: [], solved: [], tutorial: 0 };
}

function save(progress: Progress, userId?: string) {
  try {
    window.localStorage.setItem(key(userId), JSON.stringify(progress));
    return true;
  } catch {
    return false;
  }
}

function emptyScores(): Record<Skill, Score> {
  return {
    openings: { total: 0, good: 0 }, safety: { total: 0, good: 0 },
    hits: { total: 0, good: 0 }, bearoff: { total: 0, good: 0 }, cube: { total: 0, good: 0 },
  };
}

// Assign one topic per graded decision. Only classify a hit if the played
// or recommended turn actually hits, including a hit followed by moving on.
export function topic(turn: History): CheckerSkill {
  const { board_before: board, player, analysis_result, move_played } = turn;
  if ([6, 13, 8, 24, 19, 12, 17, 1].every((p, i) => {
    const point = board.points[p - 1];
    return point.owner === (i < 4 ? "WHITE" : "BLACK") &&
      point.checker_count === [5, 5, 3, 2][i % 4];
  })) return "openings";
  if (!board.bar_counts[player] && board.points.every((p, i) =>
    p.owner !== player || (player === "WHITE" ? i < 6 : i >= 18))) return "bearoff";
  if ([move_played, analysis_result?.best_move].some((t) => t?.moves.some((m) => {
    const at = m.to_point && board.points[m.to_point - 1];
    return at && at.owner !== player && at.checker_count === 1;
  }))) return "hits";
  return "safety";
}

type Match = {
  game_id: string;
  winner: PlayerColor | null;
  match_length: number;
  mode: string;
  move_history: History[];
};
export function recordLearningMatch(game: Match, player: PlayerColor | null, userId?: string) {
  if (!player || !game.winner || game.mode === "LOCAL") return;
  const progress = readProgress(userId);
  if (progress.matches.some((m) => m.id === game.game_id)) return;
  const scores = emptyScores();
  const mistakes: (Review["mistakes"][number] & { loss: number })[] = [];
  game.move_history.forEach((entry, i) => {
    const analysis = entry.analysis_result;
    if (entry.player !== player || !analysis || !entry.move_played.moves.length ||
        (analysis.choice_count != null && analysis.choice_count < 2)) return;
    const skill = topic(entry);
    scores[skill].total++;
    if (analysis.classification === "GOOD") {
      scores[skill].good++;
    } else {
      // Save just the puzzle, never account data, dice proofs or the answer.
      const { board_before, dice_roll, score_before, cube_value } = entry;
      const position = { board_before, player, dice_roll, score_before, cube_value, match_length: game.match_length };
      mistakes.push({ position, turn: i + 1, skill, loss: analysis.equity_loss });
    }
  });
  progress.matches.unshift({
    id: game.game_id, length: game.match_length, scores, cubes: [],
    mistakes: mistakes.sort((a, b) => b.loss - a.loss).slice(0, 4),
  });
  progress.matches = progress.matches.slice(0, 20);
  save(progress, userId);
}

export function recordCubeReview(
  gameId: string, decisions: CubeDecision[], player: PlayerColor | null, userId?: string,
) {
  if (!player || !decisions.length) return;
  const progress = readProgress(userId);
  const match = progress.matches.find((m) => m.id === gameId);
  if (!match) return;
  const personal = decisions.filter((d) => d.player === player);
  const errors = personal.filter((d) => d.verdict === "error");
  match.scores.cube = { total: personal.length, good: personal.length - errors.length };
  match.cubes = errors.slice(0, 3);
  save(progress, userId);
}

export function summarize(matches: Review[]) {
  const scores = emptyScores();
  const topics = Object.keys(skills) as Skill[];
  for (const m of matches) {
    for (const skill of topics) {
      scores[skill].good += m.scores[skill].good;
      scores[skill].total += m.scores[skill].total;
    }
  }
  const misses = (s: Skill) => scores[s].total - scores[s].good;
  const suggested = topics.filter((s) => misses(s) > 0).sort((a, b) => misses(b) - misses(a))[0];
  return { scores, suggested };
}

/** Compare two equally sized groups. Cube opportunities can be absent from
 * one group, so the trend only counts graded checker decisions. */
export function checkerTrend(matches: Review[]) {
  const size = Math.min(5, Math.floor(matches.length / 2));
  if (!size) return null;
  function rate(from: number) {
    const { scores } = summarize(matches.slice(from, from + size));
    let good = 0, total = 0;
    for (const [skill, score] of Object.entries(scores)) {
      if (skill === "cube") continue;
      good += score.good;
      total += score.total;
    }
    return total ? Math.round(100 * good / total) : null;
  }
  const previous = rate(size), latest = rate(0);
  return previous === null || latest === null ? null : { previous, latest, size };
}

// Use the player's local calendar so the puzzle changes at local midnight.
export function localDay(date = new Date()) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
}

export function streak(solved: string[], day: number) {
  const days = new Set(solved);
  if (!days.has(String(day))) day--;
  let count = 0;
  while (days.has(String(day--))) count++;
  return count;
}

export function recordLesson(lesson: number | "daily", day: number, userId?: string) {
  const progress = readProgress(userId);
  if (lesson === "daily") {
    if (!progress.solved.includes(String(day))) progress.solved.push(String(day));
  } else {
    progress.tutorial = Math.max(progress.tutorial, lesson);
  }
  return save(progress, userId);
}
