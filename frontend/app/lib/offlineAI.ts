import type { BoardState, DiceRoll, PlayerColor, TurnMoveResponse } from "./boardAdapter";
import type { ComputerDifficulty } from "./difficulty";
import { applyTurn, boardHash, initialBoard, legalTurns, other, winMultiplier } from "./offlineRules.ts";

// Keep the offline opponent aligned with the server's fallback evaluator.
const weights: Record<ComputerDifficulty, number[]> = {
  BEGINNER: [20, 20, 20, 20, 20],
  INTERMEDIATE: [50, 30, 20],
  ADVANCED: [80, 20],
  EXPERT: [100],
};

// Indices are the high and low die. Coordinates are always from White's side.
const openings: Record<number, [number, number][]> = {
  11: [[13, 11], [13, 11], [6, 5], [6, 5]],
  21: [[13, 11], [6, 5]],
  22: [[13, 11], [13, 11], [6, 4], [6, 4]],
  31: [[8, 5], [6, 5]],
  32: [[24, 21], [13, 11]],
  33: [[8, 5], [8, 5], [6, 3], [6, 3]],
  41: [[13, 9], [24, 23]],
  42: [[8, 4], [6, 4]],
  43: [[13, 9], [13, 10]],
  44: [[24, 20], [24, 20], [13, 9], [13, 9]],
  51: [[24, 23], [13, 8]],
  52: [[24, 22], [13, 8]],
  53: [[8, 3], [6, 3]],
  54: [[13, 9], [13, 8]],
  55: [[24, 19], [24, 19], [13, 8], [13, 8]],
  61: [[13, 7], [8, 7]],
  62: [[24, 18], [13, 11]],
  63: [[24, 18], [13, 10]],
  64: [[24, 18], [13, 9]],
  65: [[24, 18], [18, 13]],
  66: [[24, 18], [24, 18], [13, 7], [13, 7]],
};

function side(board: BoardState, player: PlayerColor) {
  const bar = board.bar_counts[player];
  const off = board.borne_off_counts[player];
  let back = bar ? 25 : 0;
  let pips = bar * 25;
  let homeMoves = bar * 4;
  let made = 0, blots = 0;
  let row = "";
  for (let distance = 1; distance <= 24; distance++) {
    const point = board.points[player === "WHITE" ? distance - 1 : 24 - distance];
    if (point.owner !== player) continue;
    const count = point.checker_count;
    pips += distance * count;
    back = Math.max(back, distance);
    homeMoves += Math.floor((distance - 1) / 6) * count;
    if (count === 1) blots++;
    else made++;
    if (distance <= 6 && off >= 12) row += String(distance).repeat(count);
  }
  return { bar, off, back, pips, made, blots, homeMoves, row };
}

// Exact small races as in backend/app/bearoff.py. A row is the sorted distances
// of at most three home checkers (e.g. "166"). Only 84 rows are possible.
type RaceRoll = { weight: number; outcomes: Set<string> };
const rollCache = new Map<string, RaceRoll[]>();
const raceCache = new Map<string, number>();

function racePlays(row: string, dice: number[], outcomes: Set<string>) {
  if (!row || !dice.length) {
    outcomes.add(row);
    return;
  }
  const [die, ...rest] = dice;
  for (let i = 0; i < row.length; i++) {
    if (row[i] === row[i - 1]) continue;
    const target = Number(row[i]) - die;
    if (target < 0 && row[i] !== row[row.length - 1]) continue;
    let next = row.slice(0, i) + row.slice(i + 1);
    if (target > 0) next = [...next, String(target)].sort().join("");
    racePlays(next, rest, outcomes);
  }
}

function raceRolls(row: string) {
  const cached = rollCache.get(row);
  if (cached) return cached;
  const rolls: RaceRoll[] = [];
  for (let a = 1; a <= 6; a++) {
    for (let b = a; b <= 6; b++) {
      const outcomes = new Set<string>();
      if (a === b) racePlays(row, [a, a, a, a], outcomes);
      else {
        racePlays(row, [a, b], outcomes);
        racePlays(row, [b, a], outcomes);
      }
      rolls.push({ weight: a === b ? 1 : 2, outcomes });
    }
  }
  rollCache.set(row, rolls);
  return rolls;
}

function raceChance(rolling: string, waiting: string): number {
  const key = rolling + "/" + waiting;
  const cached = raceCache.get(key);
  if (cached !== undefined) return cached;
  let losses = 0;
  for (const { weight, outcomes } of raceRolls(rolling)) {
    if (outcomes.has("")) continue;
    let best = 1;
    for (const after of outcomes) best = Math.min(best, raceChance(waiting, after));
    losses += weight * best;
  }
  const chance = 1 - losses / 36;
  raceCache.set(key, chance);
  return chance;
}

/** Estimate for the player about to roll. */
export function winChance(board: BoardState, player: PlayerColor): number {
  const us = side(board, player), them = side(board, other(player));
  if (us.off === 15) return 1;
  if (them.off === 15) return 0;
  if (us.row.length === 15 - us.off && them.row.length === 15 - them.off) {
    return raceChance(us.row, them.row);
  }
  const contact = us.back + them.back >= 25;
  const structure = 0.085 * (us.made - them.made) + 0.065 * (them.blots - us.blots);
  const equity = 0.32 * (us.off - them.off) + 0.012 * (them.pips - us.pips)
    + 0.13 * (them.bar - us.bar) + (contact ? structure : 0);
  return 1 / (1 + Math.exp(-2.2 * equity));
}

const openingKey = boardHash(initialBoard());

function bookPlay(turns: TurnMoveResponse[]) {
  const { die_1: a, die_2: b } = turns[0].dice_roll;
  const book = openings[10 * Math.max(a, b) + Math.min(a, b)];
  const point = (n: number) => turns[0].player === "WHITE" ? n : 25 - n;
  const expected = book.map(([from, to]) => [point(from), point(to)]).sort().join();
  return turns.find(t => t.moves.map(m => [m.from_point, m.to_point]).sort().join() === expected);
}

type RankedTurn = { turn: TurnMoveResponse; score: number };

export function rankTurns(board: BoardState, player: PlayerColor, turns: TurnMoveResponse[]): RankedTurn[] {
  const book = turns.length && boardHash(board) === openingKey ? bookPlay(turns) : undefined;
  const unique = new Map<string, RankedTurn>();
  for (const turn of turns) {
    const after = applyTurn(board, turn);
    const key = boardHash(after);
    if (!unique.has(key) || turn === book) {
      unique.set(key, { turn, score: 1 - winChance(after, other(player)) });
    }
  }
  const ranked = [...unique.values()].sort((a, b) => b.score - a.score);
  // Prefer the book play over an opening the simple heuristic overrates.
  if (book) {
    const index = ranked.findIndex(r => r.turn === book);
    if (index > 0) {
      const [best] = ranked.splice(index, 1);
      best.score = ranked[0].score;
      ranked.unshift(best);
    }
  }
  return ranked;
}

export function chooseTurn(ranked: RankedTurn[], difficulty: ComputerDifficulty, random = Math.random): TurnMoveResponse {
  if (!ranked.length) throw new Error("No computer turn available");
  const choices = weights[difficulty].slice(0, ranked.length);
  if (choices.length === 1) return ranked[0].turn;
  let draw = random() * choices.reduce((sum, weight) => sum + weight, 0);
  for (const [index, weight] of choices.entries()) {
    draw -= weight;
    if (draw < 0) return ranked[index].turn;
  }
  return ranked[choices.length - 1].turn;
}

type Game = {
  board_state: BoardState;
  score: Record<PlayerColor, number>;
  match_length: number;
  cube_value: number;
  current_turn: PlayerColor;
  current_dice_roll: DiceRoll | null;
  cube_offered_by: PlayerColor | null;
};

// Gammons include backgammons. Each extra stake is counted once.
function outcomeValue(board: BoardState, player: PlayerColor, win: number, value: (multiplier: number) => number) {
  const single = value(1);
  const opponent = other(player);
  if (board.borne_off_counts[opponent]) return win * single;
  const off = board.borne_off_counts[player];
  const bar = Math.max(0, board.bar_counts[opponent] - board.bar_counts[player]);
  const made = Math.max(0, side(board, player).made - side(board, opponent).made);
  const gammon = win * (0.04 + 0.018 * off + 0.02 * bar);
  const backgammon = win * (0.005 + 0.01 * bar + 0.005 * made);
  return win * single + gammon * (value(2) - single) + backgammon * (value(3) - value(2));
}

// Fallback match equity from backend/app/cube.py. Assume even future games.
const matchCache = new Map<string, number>();
function matchChance(need: number, theirs: number, postCrawford: boolean): number {
  if (need <= 0) return 1;
  if (theirs <= 0) return 0;
  const key = [need, theirs, postCrawford].join("/");
  const cached = matchCache.get(key);
  if (cached !== undefined) return cached;
  const stake = postCrawford ? 2 : 1;
  const next = Math.min(need, theirs) === 1;
  const chance = (matchChance(need - stake, theirs, next) + matchChance(need, theirs - stake, next)) / 2;
  matchCache.set(key, chance);
  return chance;
}

/** Both choices use the offerer's position and stake before doubling. */
export function cubeDecision(game: Game) {
  const player = game.cube_offered_by ?? game.current_turn;
  const opponent = other(player);
  const board = game.board_state;
  const us = side(board, player);
  if (us.back === 1 && us.off >= 13) {
    return { double: board.borne_off_counts[opponent] > 0, take: false };
  }
  const need = game.match_length - game.score[player];
  const theirs = game.match_length - game.score[opponent];
  const chance = (won: number, lost: number) => matchChance(need - won, theirs - lost, theirs === 1);
  const win = winChance(board, player);
  const play = (stake: number) =>
    outcomeValue(board, player, win, n => chance(n * stake, 0))
    + outcomeValue(board, opponent, 1 - win, n => chance(0, n * stake));
  const cube = game.cube_value;
  const roll = play(cube), take = play(2 * cube), pass = chance(cube, 0);
  const reserve = theirs > cube ? 0.15 * (pass - chance(0, cube)) : 0;
  return { double: roll < pass && (take >= pass || take > roll + reserve), take: take <= pass };
}

/** Concede only a proven loss in an unobstructed race, before rolling. */
export function computerResignation(game: Game, declinedMultiplier = 0): 1 | 2 | null {
  const white = side(game.board_state, "WHITE"), black = side(game.board_state, "BLACK");
  if (!white.back || !black.back || white.back + black.back >= 25) return null;
  // White removes at least two pips per roll. Give Black four sixes each time.
  const budget = 4 * Math.ceil(white.pips / 2);
  if (black.homeMoves + 15 - black.off <= budget) return null;
  const need = game.match_length - game.score.WHITE;
  if (black.off || game.cube_value >= need) return declinedMultiplier < 1 ? 1 : null;
  if (black.back > 18 && game.cube_value * 2 < need) return null;
  return black.homeMoves + 1 > budget && declinedMultiplier < 2 ? 2 : null;
}

export function acceptsResignation(game: Game, multiplier: 1 | 2): boolean {
  const cube = game.cube_value;
  const points = multiplier * cube;
  const need = game.match_length - game.score.BLACK;
  const board = game.board_state;
  if (points >= Math.min(need, cube * winMultiplier(board, "BLACK"))) return true;
  // Account for the best play still available to White on an exposed roll.
  const roll = game.current_dice_roll;
  const best = roll && rankTurns(board, "WHITE", legalTurns(board, "WHITE", roll))[0];
  const after = best ? applyTurn(board, best.turn) : board;
  const white = best ? best.score : winChance(board, "WHITE");
  const expected = outcomeValue(after, "BLACK", 1 - white, n => Math.min(need, n * cube))
    - white * Math.min(cube, game.match_length - game.score.WHITE);
  return points >= expected;
}
