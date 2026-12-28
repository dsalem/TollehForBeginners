import type { BoardState, PlayerColor, SingleCheckerMovePayload } from "./boardAdapter";

export function opponent(player: PlayerColor): PlayerColor {
  return player === "WHITE" ? "BLACK" : "WHITE";
}

export function cloneBoard(board: BoardState): BoardState {
  return {
    points: board.points.map((point) => ({
      owner: point.owner,
      checker_count: point.checker_count,
    })),
    bar_counts: {
      WHITE: board.bar_counts.WHITE,
      BLACK: board.bar_counts.BLACK,
    },
    borne_off_counts: {
      WHITE: board.borne_off_counts.WHITE,
      BLACK: board.borne_off_counts.BLACK,
    },
  };
}

export function applyMoveToBoard(
  board: BoardState,
  player: PlayerColor,
  move: SingleCheckerMovePayload,
): boolean {
  if (move.from_bar) {
    if (board.bar_counts[player] <= 0) {
      return false;
    }
    board.bar_counts[player] -= 1;
  } else {
    if (move.from_point === null) {
      return false;
    }

    const source = board.points[move.from_point - 1];
    if (!source || source.owner !== player || source.checker_count <= 0) {
      return false;
    }

    source.checker_count -= 1;
    if (source.checker_count === 0) {
      source.owner = null;
    }
  }

  if (move.to_borne_off) {
    board.borne_off_counts[player] += 1;
    return true;
  }

  if (move.to_point === null) {
    return false;
  }

  const destination = board.points[move.to_point - 1];
  if (!destination) {
    return false;
  }

  const opposingPlayer = opponent(player);
  if (destination.owner === opposingPlayer && destination.checker_count >= 2) {
    return false;
  }

  if (destination.owner === opposingPlayer && destination.checker_count === 1) {
    board.bar_counts[opposingPlayer] += 1;
    destination.owner = player;
    destination.checker_count = 1;
    return true;
  }

  if (destination.owner === null) {
    destination.owner = player;
    destination.checker_count = 1;
    return true;
  }

  if (destination.owner !== player) {
    return false;
  }

  destination.checker_count += 1;
  return true;
}

// A position is either a point number or one of the two trays. The index
// is zero-based, so the same geometry can draw resting and moving pieces.
export type Slot = { location: number | "bar" | "off"; index: number };
export type Flight = {
  // Keep the original slots and lifted board when tracing a move backwards.
  reverse?: boolean;
  player: PlayerColor;
  from: Slot;
  to: Slot;
  hit: Slot | null;
  before: BoardState;
  lifted: BoardState;
  after: BoardState;
};

export function planTurn(
  before: BoardState,
  turn: { player: PlayerColor; moves: SingleCheckerMovePayload[] },
): Flight[] {
  const flights: Flight[] = [];
  const player = turn.player;
  const other = opponent(player);
  for (const move of turn.moves) {
    const after = cloneBoard(before);
    if (!applyMoveToBoard(after, player, move)) return [];
    const lifted = cloneBoard(before);
    const from: Slot = move.from_bar
      ? { location: "bar", index: --lifted.bar_counts[player] }
      : { location: move.from_point!, index: --lifted.points[move.from_point! - 1].checker_count };
    if (typeof from.location === "number" && !from.index)
      lifted.points[from.location - 1].owner = null;
    const to: Slot = move.to_borne_off
      ? { location: "off", index: after.borne_off_counts[player] - 1 }
      : { location: move.to_point!, index: after.points[move.to_point! - 1].checker_count - 1 };
    // The hit checker is drawn on the motion layer, waiting at its point
    // until impact. It should never appear twice or vanish before contact.
    let hit: Slot | null = null;
    if (after.bar_counts[other] > before.bar_counts[other] && typeof to.location === "number") {
      hit = { location: "bar", index: before.bar_counts[other] };
      lifted.points[to.location - 1] = { owner: null, checker_count: 0 };
    }
    flights.push({ player, from, to, hit, before, lifted, after });
    before = after;
  }
  return flights;
}

export function isOpponentTurn(mode: string, local: PlayerColor | null, mover: PlayerColor) {
  return mode === "VS_COMPUTER"
    ? mover === "BLACK"
    : mode === "ONLINE_MULTIPLAYER" && local !== null && mover !== local;
}

// Black stays on turn while the player considers an offer, including after a reload.
export function canStepComputer(game: {
  mode: string;
  current_turn: PlayerColor;
  winner: PlayerColor | null;
  cube_offered_by: PlayerColor | null;
  resignation_offer?: { player: PlayerColor } | null;
} | null) {
  return game?.mode === "VS_COMPUTER" && game.current_turn === "BLACK" &&
    !game.winner && !game.cube_offered_by && !game.resignation_offer;
}
