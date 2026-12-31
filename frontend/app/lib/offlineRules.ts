import type { BoardState, DiceRoll, PlayerColor, TurnMoveResponse } from "./boardAdapter";
import { applyMoveToBoard, cloneBoard, opponent as other } from "./turnPlayback.ts";

export { other };
type Move = TurnMoveResponse["moves"][number];

export function initialBoard(): BoardState {
  const points: BoardState["points"] = Array.from({ length: 24 }, () => ({
    owner: null, checker_count: 0,
  }));
  for (const [point, checker_count] of [[24, 2], [13, 5], [8, 3], [6, 5]]) {
    points[point - 1] = { owner: "WHITE", checker_count };
    points[24 - point] = { owner: "BLACK", checker_count };
  }
  return {
    points,
    bar_counts: { WHITE: 0, BLACK: 0 },
    borne_off_counts: { WHITE: 0, BLACK: 0 },
  };
}

/** Two otherwise different turns can leave exactly the same board. */
export function boardHash(board: BoardState): string {
  const points = board.points
    .map((p) => `${p.owner === "WHITE" ? "W" : p.owner === "BLACK" ? "B" : "_"}${p.checker_count}`)
    .join(",");
  return `${points}|w${board.bar_counts.WHITE}b${board.bar_counts.BLACK}|W${board.borne_off_counts.WHITE}B${board.borne_off_counts.BLACK}`;
}

function distance(player: PlayerColor, point: number) {
  return player === "WHITE" ? point : 25 - point;
}

function steps(board: BoardState, player: PlayerColor, die: number): Move[] {
  const moves: Move[] = [];
  function add(from_point: number | null, to_point: number | null) {
    if (to_point !== null) {
      const point = board.points[to_point - 1];
      if (point.owner === other(player) && point.checker_count >= 2) return;
    }
    moves.push({
      player, from_point, to_point,
      from_bar: from_point === null,
      to_borne_off: to_point === null,
    });
  }

  if (board.bar_counts[player] > 0) {
    add(null, player === "WHITE" ? 25 - die : die);
    return moves;
  }

  const furthest = board.points.reduce((max, point, index) =>
    point.owner === player ? Math.max(max, distance(player, index + 1)) : max, 0);
  board.points.forEach((point, index) => {
    if (point.owner !== player) return;
    const from = index + 1;
    const pips = distance(player, from);
    if (die < pips) {
      add(from, player === "WHITE" ? from - die : from + die);
    } else if (furthest <= 6 && (die === pips || pips === furthest)) {
      // An oversized die can only take off the furthest remaining checker.
      add(from, null);
    }
  });
  return moves;
}

/** Preserve all play orders for the move builder. An empty list means a forced pass. */
export function legalTurns(board: BoardState, player: PlayerColor, roll: DiceRoll): TurnMoveResponse[] {
  const { die_1: a, die_2: b } = roll;
  if (![a, b].every((die) => Number.isInteger(die) && die >= 1 && die <= 6)) {
    throw new RangeError("Each die must be between 1 and 6.");
  }
  const turns: TurnMoveResponse[] = [];
  let longest = 0;
  let firstDie = 0;

  function record(moves: Move[], die: number) {
    // Use the maximum possible number of dice. If only one is playable,
    // the higher die is compulsory whenever it can be played.
    if (!moves.length || moves.length < longest) return;
    if (moves.length === 1 && die < firstDie) return;
    if (moves.length > longest || (moves.length === 1 && die > firstDie)) {
      turns.length = 0;
      longest = moves.length;
      firstDie = die;
    }
    turns.push({ player, dice_roll: roll, moves });
  }

  function search(position: BoardState, dice: number[], moves: Move[]) {
    const next = steps(position, player, dice[moves.length]);
    if (!next.length) record(moves, dice[0]);
    for (const move of next) {
      const path = [...moves, move];
      // The last step is already legal. Only copy boards needed for further searches.
      if (path.length === dice.length) record(path, dice[0]);
      else search(applyTurn(position, { player, dice_roll: roll, moves: [move] }), dice, path);
    }
  }

  if (a === b) {
    search(board, [a, a, a, a], []);
  } else {
    search(board, [a, b], []);
    search(board, [b, a], []);
  }
  return turns;
}

/** Apply a generated legal turn without changing the original position. */
export function applyTurn(board: BoardState, turn: TurnMoveResponse): BoardState {
  const result = cloneBoard(board);
  for (const move of turn.moves) {
    if (!applyMoveToBoard(result, turn.player, move)) throw new Error("Invalid checker move.");
  }
  return result;
}

export function winMultiplier(board: BoardState, winner: PlayerColor): number {
  const loser = other(winner);
  if (board.borne_off_counts[loser] > 0) return 1;
  const trapped = board.points.some((point, i) => point.owner === loser && distance(winner, i + 1) <= 6);
  return board.bar_counts[loser] > 0 || trapped ? 3 : 2;
}
