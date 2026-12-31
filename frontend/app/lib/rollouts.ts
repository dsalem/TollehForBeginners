import type { TurnMoveResponse } from "./boardAdapter";

export type Candidate = {
  moves: [number | null, number | null][];
  played: boolean;
  hint: boolean;
  chance: number;
  loss: number;
  margin: number;
  close: boolean;
};

export type RolloutResult = {
  trials: number;
  depth: number;
  basis: "game" | "match";
  candidates: Candidate[];
};

export type RolloutTurn = {
  index: number;
  state: "queued" | "running" | "done" | "failed" | "forced";
  full: boolean;
  result: RolloutResult | null;
};
export type RolloutStatus = { turns: RolloutTurn[] };
export type ReviewRequest = <T>(path: string, init?: RequestInit) => Promise<T>;

export function pending(turn: RolloutTurn) {
  return turn.state === "queued" || turn.state === "running";
}

export function rolloutSummary(report?: RolloutStatus) {
  const turns = report?.turns.filter(t => t.state !== "forced") ?? [];
  if (!turns.length) return "";
  const complete = turns.filter(t => t.state === "done").length;
  if (turns.some(pending)) return `Analyzing · ${complete} of ${turns.length} ready`;
  if (turns.some(t => t.state === "failed")) return `${complete} of ${turns.length} ready · Retry available`;
  return `${complete} ${complete === 1 ? "rollout" : "rollouts"} ready`;
}

export function rolloutVerdict(result: RolloutResult) {
  const played = result.candidates.find(c => c.played);
  if (!played) return "Comparison unavailable";
  if (!played.close) return "A stronger play emerged";
  if (result.candidates.slice(1).some(c => c.close)) return "Too close to call";
  return "Played the top choice";
}

export function candidateTurn(turn: TurnMoveResponse, candidate: Candidate): TurnMoveResponse {
  return {
    player: turn.player,
    dice_roll: turn.dice_roll,
    moves: candidate.moves.map(([from_point, to_point]) => ({
      player: turn.player, from_point, to_point,
      from_bar: from_point === null, to_borne_off: to_point === null,
    })),
  };
}

// Never discard a finished comparison when the server expires its copy or
// the player has requested a longer run for the same position.
export function preserveResults(previous: RolloutStatus | undefined, next: RolloutStatus) {
  const turns = new Map(next.turns.map(turn => [turn.index, turn]));
  for (const old of previous?.turns ?? []) {
    if (!old.result) continue;
    const current = turns.get(old.index);
    if (!current || (old.state === "done" && old.full))
      turns.set(old.index, { ...old, state: "done" });
    else if (!current.result) turns.set(old.index, { ...current, result: old.result });
  }
  return { turns: [...turns.values()].sort((a, b) => a.index - b.index) };
}
