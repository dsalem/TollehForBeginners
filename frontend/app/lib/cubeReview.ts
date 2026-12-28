import type { BoardState, PlayerColor } from "./boardAdapter";

export type CubeAction = "roll" | "double" | "take" | "pass";
export type CubeDecision = {
  game_number: number;
  turn_index: number;
  has_checker_turn?: boolean;
  board_before: BoardState;
  score: Record<PlayerColor, number>;
  cube_value: number;
  cube_owner: PlayerColor | null;
  player: PlayerColor;
  action: CubeAction;
  recommended: CubeAction;
  verdict: "correct" | "error" | "close";
  source: "gnu" | "estimate";
  too_good: boolean;
  played_chance: number | null;
  alternative_chance: number | null;
  response: "take" | "pass" | null;
  expected_response: "take" | "pass";
};
export type CubeReviewPage = {
  decisions: CubeDecision[];
  next_offset: number | null;
  total: number;
  partial: boolean;
};

export function cubeTitle(d: CubeDecision): string {
  const redouble = d.cube_value > 1;
  if (d.verdict === "close") return "Either choice works";
  if (d.verdict === "error") {
    if (d.action === "roll") return redouble ? "Missed redouble" : "Missed double";
    if (d.action === "take") return "Should have passed";
    if (d.action === "pass") return "Should have taken";
    return d.too_good ? "Too good to double" : "Should have rolled";
  }
  if (d.action === "roll") return d.too_good ? "Right to play on" : "Correct to roll";
  if (d.action === "double") return redouble ? "Correct redouble" : "Correct double";
  return d.action === "take" ? "Correct take" : "Correct pass";
}

export function cubeAction(action: CubeAction, value: number): string {
  if (action === "roll") return "Roll";
  if (action === "double") return `${value > 1 ? "Redouble" : "Double"} to ${2 * value}`;
  if (action === "take") return `Take at ${2 * value}`;
  return `Pass for ${value}`;
}

export function cubeHasCheckerTurn(d: CubeDecision) {
  // Older servers only allowed a pass to end the game before checker play.
  return d.has_checker_turn ?? d.response !== "pass";
}

export function cubeLabel(d: CubeDecision, name: string) {
  const where = cubeHasCheckerTurn(d) ? `T${d.turn_index + 1}` : `G${d.game_number}`;
  const play = d.action === "roll" && d.verdict === "error"
    ? `Missed ×${d.cube_value * 2}`
    : { roll: "Roll", double: `Offer ×${d.cube_value * 2}`, take: "Take", pass: "Pass" }[d.action];
  return `${where} · ${name} · ${play}`;
}

export function cubeGroups(decisions: CubeDecision[], player: PlayerColor | null) {
  const all = decisions.map((_, index) => index);
  const personal = player ? all.filter((i) => decisions[i].player === player) : all;
  const errors = personal.filter((i) => decisions[i].verdict === "error");
  const highlights = personal.filter((i) =>
    decisions[i].action !== "roll" || decisions[i].verdict === "error");
  // Let someone who only had routine rolls still review those choices.
  const focus = highlights.length ? highlights : personal.length ? personal : all;
  return { all, personal, errors, focus, first: errors[0] ?? focus[0] };
}

export function cubeSummary(decisions: CubeDecision[], player: PlayerColor | null) {
  const { personal, errors } = cubeGroups(decisions, player);
  if (!personal.length) return "Opponent’s decisions";
  const missed = errors.filter((i) => decisions[i].action === "roll").length;
  const replies = personal.filter((i) => ["take", "pass"].includes(decisions[i].action));
  const notes = [];
  if (missed) notes.push(`${missed} missed double${missed === 1 ? "" : "s"}`);
  const offers = errors.filter((i) => decisions[i].action === "double").length;
  if (offers) notes.push(`${offers} incorrect offer${offers === 1 ? "" : "s"}`);
  if (replies.length === 1) {
    notes.push(cubeTitle(decisions[replies[0]]));
  } else if (replies.length) {
    const good = replies.filter((i) => decisions[i].verdict !== "error").length;
    notes.push(`${good}/${replies.length} replies correct`);
  }
  if (!notes.length) notes.push(`${personal.length} reviewed · No errors`);
  return notes.join(" · ");
}
