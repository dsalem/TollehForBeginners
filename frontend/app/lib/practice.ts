import { moveToLabel, type BoardState, type SingleCheckerMovePayload as Move } from "./boardAdapter.ts";
import { dailyClues, dailyPositions } from "./dailyPositions.ts";
import type { CheckerSkill, Position } from "./learning";

type Layout = Record<number, number>;
type Pair = [number | null, number | null];
type Dice = [number, number];
export type Sequences = Pair[][];

function position(white: Layout, black: Layout, [die_1, die_2]: Dice, bar = 0): Position {
  const onBoard = (side: Layout) => Object.values(side).reduce((a, b) => a + b, 0);
  const board_before: BoardState = {
    points: Array.from({ length: 24 }, (_, i) => ({
      owner: white[i + 1] ? "WHITE" : black[i + 1] ? "BLACK" : null,
      checker_count: white[i + 1] ?? black[i + 1] ?? 0,
    })),
    bar_counts: { WHITE: bar, BLACK: 0 },
    borne_off_counts: { WHITE: 15 - onBoard(white) - bar, BLACK: 15 - onBoard(black) },
  };
  return { player: "WHITE", board_before, dice_roll: { die_1, die_2 } };
}

const whiteStart = { 24: 2, 13: 5, 8: 3, 6: 5 };
const blackStart = { 1: 2, 12: 5, 17: 3, 19: 5 };
const split = { 1: 1, 2: 1, 12: 4, 15: 1, 17: 3, 19: 5 };
const homeRace = { 19: 2, 20: 2, 21: 1, 22: 1, 23: 1 };
export const lessons: {
  title: string; task: string; why: string; board: Position; moves: Pair[];
}[] = [
  {
    title: "Move toward home",
    task: "White moves from 24 down to 1. Use your 6 to move a checker from 24 to 18, then your 5 to move it to 13.",
    why: "Each die pays for one move. You can move the same checker twice when both landing points are open. Doubles give four moves.",
    board: position(whiteStart, blackStart, [6, 5]), moves: [[24, 18], [18, 13]],
  },
  {
    title: "Block a point",
    task: "Use the 3 to move from 8 to 5. Bring a second checker from 6 to 5 with your 1.",
    why: "Two checkers make a point. Black cannot land on point 5 or hit either checker there.",
    board: position(whiteStart, blackStart, [3, 1]), moves: [[8, 5], [6, 5]],
  },
  {
    title: "Hit and cover",
    task: "A lone checker is called a blot. Move from 6 to 2 to hit Black, then use the 6 to cover it from 8.",
    why: "The hit sends Black to the bar. Covering your checker keeps Black from hitting back when they re-enter.",
    board: position(whiteStart, split, [4, 6]), moves: [[6, 2], [8, 2]],
  },
  {
    title: "Return from the bar",
    task: "Enter before moving anything else. The 6 is blocked at point 19. Use the 2 to enter on 23, then move from 24 to 18.",
    why: "Count from 25 when White enters. If every entry is blocked, you lose that turn.",
    board: position({ ...whiteStart, 13: 4 }, blackStart, [6, 2], 1),
    moves: [[null, 23], [24, 18]],
  },
  {
    title: "Bear off to win",
    task: "With all remaining checkers home, remove the checker on 4 with the 4. Use the 3 to take the last one off point 2.",
    why: "A higher die can take off your farthest checker. The first player to bear off all 15 wins.",
    board: position({ 4: 1, 2: 1 }, { 23: 2 }, [4, 3]), moves: [[4, null], [2, null]],
  },
];

const openings: Dice[] = [
  [3, 1], [6, 5], [4, 2], [6, 1], [5, 3], [5, 2], [6, 4], [4, 3],
  [3, 2], [6, 2], [2, 1], [5, 1], [6, 3], [5, 4], [4, 1],
];
const drills: Record<CheckerSkill, Position[]> = {
  openings: openings.map((dice) => position(whiteStart, blackStart, dice)),
  safety: openings.map((dice) => position(whiteStart, split, dice)),
  hits: openings.map((dice) => {
    // A direct shot from point 13, or from point 6 for the 5–1 roll.
    const die = dice.find((d) => d !== 1 && d !== 5);
    const at = die ? 13 - die : 5;
    return position(whiteStart, { ...blackStart, 12: 4, [at]: 1 }, dice);
  }),
  bearoff: openings.map((dice, i) => position(
    { 1: 1, 2: i % 3, 3: 2, 4: 1, 5: 1, 6: 2 }, homeRace, dice,
  )),
};
export function drill(skill: CheckerSkill, index: number) {
  return drills[skill][index % drills[skill].length];
}

// Keep the position stable across renders so grading a play doesn't restart analysis.
const dailies = dailyPositions.map(([white, black, dice, clue]) => ({
  position: position(white, black, dice), clue: dailyClues[clue],
}));

export function dailyPuzzle(day: number) {
  return dailies[day % dailies.length];
}

export const clues: Record<CheckerSkill, string> = {
  openings: "Can both dice build one safe point? If that’s hard, consider advancing a back checker.",
  safety: "Look at the checkers you leave behind. Which ones could Black reach on the next roll?",
  hits: "Look for an opposing checker alone on a point. After hitting, can you protect your own checker?",
  bearoff: "Compare how many checkers you take off and how useful your next roll will be.",
};

export const cubeLessons = [
  {
    title: "Take or pass?",
    prompt: "Black offers a double to 2. Black has five checkers left and you have just one on point 1. What do you do?",
    board: position({ 1: 1 }, { 19: 5 }, [1, 1]),
    options: ["Take", "Pass"], answer: 0,
    why: "Even with doubles, Black can take off at most four checkers. You win on your next roll, so take and play for two.",
  },
  {
    title: "Take or pass?",
    prompt: "Black doubles before rolling. Their last checker is on point 24. Yours are on point 6.",
    board: position({ 6: 2 }, { 24: 1 }, [1, 1]),
    options: ["Take", "Pass"], answer: 1,
    why: "Black wins on any roll. Passing gives up one point. Taking would cost two.",
  },
  {
    title: "Who owns the cube?",
    prompt: "You took Black’s double to 2. On a later turn, who can offer a redouble to 4?",
    board: position(whiteStart, split, [1, 1]),
    options: ["You", "Black", "Either player"], answer: 0,
    why: "Taking gives you control of the next redouble. You can offer it on your turn before rolling.",
  },
  {
    title: "One point away",
    prompt: "White just reached 4–2 in a match to 5 for the first time. Can Black double in the next game?",
    board: position(whiteStart, blackStart, [1, 1]),
    options: ["Yes", "No"], answer: 1,
    why: "This is the Crawford game. The cube is locked for this one game. If Black wins, doubling becomes available again.",
  },
];

export function pairMove([from_point, to_point]: Pair): Move {
  return { from_point, to_point, from_bar: from_point === null, to_borne_off: to_point === null };
}
export function nextMoves(sequences: Sequences, draft: Move[]) {
  const result = new Map<string, Move>();
  for (const sequence of sequences) {
    if (sequence.length <= draft.length || draft.some((m, i) =>
      m.from_point !== sequence[i][0] || m.to_point !== sequence[i][1])) continue;
    const move = pairMove(sequence[draft.length]);
    result.set(moveToLabel(move), move);
  }
  return [...result.values()];
}

// The rules supply legal continuations. A tap only chooses between those,
// preferring the active die and falling back if this checker can't use it.
export function practiceRoll(position: Position, draft: Move[], moves: Move[], swapped: boolean) {
  const { player, board_before, dice_roll: { die_1, die_2 } } = position;
  const high = Math.max(die_1, die_2);
  const low = Math.min(die_1, die_2);
  const distance = (point: number) => player === "WHITE" ? point : 25 - point;
  function usesFirstDie(move: Move, die: number) {
    const from = move.from_point === null ? 25 : distance(move.from_point);
    if (move.to_point !== null) return from - distance(move.to_point) === die;
    // A larger die can only take off the furthest checker.
    return from === die || (from < die && !board_before.points.some((p, i) =>
      p.owner === player && distance(i + 1) > from));
  }

  // A drag, move-list choice, or blocked first die can change the order.
  // Derive it from the draft so Undo restores the player's preference.
  const starts = draft.length ? [draft[0]] : moves;
  const canHigh = starts.some(m => usesFirstDie(m, high));
  const canLow = starts.some(m => usesFirstDie(m, low));
  const lowFirst = canLow && (!canHigh || swapped);
  const dice = lowFirst ? [low, high] : [high, low];
  const canSwap = !draft.length && high !== low && canHigh && canLow;
  const active = !moves.length ? null : dice[draft.length ? 1 : 0];
  function tap(source: number | null): Move | undefined {
    const choices = moves.filter(m => m.from_point === source);
    if (choices.length < 2 || draft.length) return choices[0];
    return choices.find(m => usesFirstDie(m, dice[0])) ?? choices[0];
  }
  return { dice, canSwap, active, tap, moves };
}
