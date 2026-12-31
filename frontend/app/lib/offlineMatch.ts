import type { BoardState, PlayerColor, SingleCheckerMovePayload, TurnMoveResponse } from "./boardAdapter";
import type { GameResult } from "./coaching";
import type { ComputerDifficulty } from "./difficulty";
import type { GameStateResponse, MoveAnalysisResponse, PostMoveAnalysisResponse } from "./gameTypes";
import type { Position } from "./learning";
import type { Sequences } from "./practice";
import { acceptsResignation, chooseTurn, computerResignation, cubeDecision, rankTurns, winChance } from "./offlineAI.ts";
import { applyTurn, boardHash, initialBoard, legalTurns, other, winMultiplier } from "./offlineRules.ts";

export type OfflineMode = "LOCAL" | "VS_COMPUTER";
export type OfflineGame = GameStateResponse & {
  mode: OfflineMode;
  offline: NonNullable<GameStateResponse["offline"]>;
  opening_turns: number[];
  game_results: GameResult[];
};
type Action =
  | { type: "roll" | "computer" | "double" }
  | { type: "move"; moves: SingleCheckerMovePayload[] }
  | { type: "resign"; multiplier: 1 | 2 }
  | { type: "answerDouble" | "answerResignation"; accept: boolean };

function die() {
  const bytes = new Uint8Array(1);
  do crypto.getRandomValues(bytes); while (bytes[0] >= 252);
  return 1 + bytes[0] % 6;
}

function openingRoll(game: OfflineGame, draw: () => number) {
  let white, black;
  do {
    white = draw();
    black = draw();
  } while (white === black);
  game.current_turn = white > black ? "WHITE" : "BLACK";
  game.current_dice_roll = { die_1: Math.max(white, black), die_2: Math.min(white, black) };
}

export function startOffline(mode: OfflineMode, length: number, difficulty: ComputerDifficulty, draw = die): OfflineGame {
  const game: OfflineGame = {
    game_id: "offline-" + crypto.getRandomValues(new Uint32Array(4)).join("-"),
    offline: { version: 1, revision: 0, crawfordPlayed: false, declined: 0 },
    mode, match_length: length, score: { WHITE: 0, BLACK: 0 }, board_state: initialBoard(),
    computer_difficulty: mode === "VS_COMPUTER" ? difficulty : null,
    computer_turn_phase: mode === "VS_COMPUTER" ? "IDLE" : null,
    current_turn: "WHITE", current_dice_roll: null, turn_number: 1, winner: null,
    cube_value: 1, cube_owner: null, cube_offered_by: null, cube_block_reason: null, is_crawford: false,
    resignation_offer: null, resignations: [], opening_turns: [0], game_results: [],
    last_computer_roll: null, last_computer_move: null, turn_history: [], move_history: [],
    post_move_analysis: null, post_game_review: null,
  };
  openingRoll(game, draw);
  game.cube_block_reason = cubeBlock(game);
  return game;
}

function cubeBlock(game: OfflineGame) {
  if (game.winner) return "Match is already finished.";
  if (game.cube_offered_by || game.resignation_offer) return "Resolve the pending offer first.";
  if (game.match_length === 1) return "Doubling is disabled in a one-point match.";
  if (game.is_crawford) return "Doubling is disabled during the Crawford game.";
  if (game.current_dice_roll) return "Offer double before rolling dice.";
  if (game.cube_owner && game.cube_owner !== game.current_turn) return "You do not own the cube.";
  if (game.score[game.current_turn] + game.cube_value >= game.match_length)
    return "A win at this cube value already wins you the match.";
  return null;
}

function award(game: OfflineGame, winner: PlayerColor, multiplier: number, reason: GameResult["reason"], draw: () => number) {
  const points = multiplier * game.cube_value;
  const before = game.score;
  game.score = { ...before, [winner]: before[winner] + points };
  game.game_results = [...game.game_results, {
    game_number: game.opening_turns.length, game_winner: winner, reason, points_won: points,
    score_before: before, score_after: game.score, cube_value: game.cube_value,
  }];
  game.cube_offered_by = null;
  game.resignation_offer = null;
  game.current_dice_roll = null;
  game.computer_turn_phase = game.mode === "VS_COMPUTER" ? "IDLE" : null;
  if (game.score[winner] >= game.match_length) {
    game.winner = winner;
    return;
  }
  game.offline.crawfordPlayed ||= game.is_crawford;
  game.is_crawford = !game.offline.crawfordPlayed && game.score[winner] === game.match_length - 1;
  game.cube_value = 1;
  game.cube_owner = null;
  game.board_state = initialBoard();
  game.turn_number = game.turn_history.length + 1;
  game.last_computer_move = game.last_computer_roll = null;
  game.offline.declined = 0;
  // The dice report includes exposed rolls even when no checker turn was submitted.
  const exposed = game.resignations?.filter(r => r.dice_roll).length ?? 0;
  game.opening_turns = [...game.opening_turns, game.turn_history.length + exposed];
  openingRoll(game, draw);
}

const startingBoard = boardHash(initialBoard());
const method = {
  ranking_method: "Offline · Basic evaluator", rollout_used: false,
  rollout_candidates_scored: 0,
};

function matchingTurn(position: Position, turns: TurnMoveResponse[], moves: SingleCheckerMovePayload[]) {
  if (!moves.length && !turns.length)
    return { player: position.player, dice_roll: position.dice_roll, moves: [] };
  const turn = turns.find(t => t.moves.length === moves.length && t.moves.every((m, i) =>
    m.from_point === moves[i].from_point && m.to_point === moves[i].to_point &&
    m.from_bar === moves[i].from_bar && m.to_borne_off === moves[i].to_borne_off));
  if (!turn) throw Error("Choose a complete legal play for this roll.");
  return turn;
}

function grade(board: BoardState, ranked: ReturnType<typeof rankTurns>, turn: TurnMoveResponse, after: BoardState): PostMoveAnalysisResponse {
  const top = ranked[0];
  const best = top?.turn ?? turn;
  const bestScore = top?.score ?? 1 - winChance(board, other(turn.player));
  const same = turn === best || boardHash(after) === boardHash(applyTurn(board, best));
  const score = same ? bestScore : 1 - winChance(after, other(turn.player));
  const loss = Math.max(0, 2 * (bestScore - score));
  return {
    ...method, opening_book_applied: boardHash(board) === startingBoard,
    choice_count: ranked.length, best_move: best, your_move: turn,
    best_equity: 2 * bestScore - 1, your_equity: 2 * score - 1, equity_loss: loss,
    best_win_probability: bestScore, your_win_probability: score,
    classification: loss <= .02 ? "GOOD" : loss <= .05 ? "INACCURACY" : loss <= .1 ? "ERROR" : "BLUNDER",
  };
}

// Practice and hints use the same legal plays and scoring as the offline opponent.
export function analyzeOffline(position: Position, moves?: SingleCheckerMovePayload[]) {
  const { board_before: board, player, dice_roll } = position;
  const turns = legalTurns(board, player, dice_roll);
  const ranked = rankTurns(board, player, turns);
  const candidates = ranked.map(({ turn, score }) => ({
    move: turn, resulting_board: applyTurn(board, turn), equity: 2 * score - 1,
    evaluation: { equity: 2 * score - 1, win_probability: score },
  }));
  const analysis: MoveAnalysisResponse = {
    ...method, opening_book_applied: boardHash(board) === startingBoard,
    best_move: candidates[0] ?? null, candidates,
  };
  const sequences: Sequences = turns.map(t => t.moves.map(m => [m.from_point, m.to_point]));
  const played = moves && matchingTurn(position, turns, moves);
  return { analysis, sequences, feedback: played ? grade(board, ranked, played, applyTurn(board, played)) : null };
}

function commit(game: OfflineGame, moves: SingleCheckerMovePayload[] | null, draw: () => number) {
  const { current_turn: player, board_state: board, current_dice_roll: roll } = game;
  if (!roll) throw Error("Roll first.");
  const turns = legalTurns(board, player, roll);
  const ranked = rankTurns(board, player, turns);
  const move = moves === null && ranked.length
    ? chooseTurn(ranked, game.computer_difficulty!)
    : matchingTurn({ player, board_before: board, dice_roll: roll }, turns, moves ?? []);
  const after = applyTurn(board, move);
  const feedback = grade(board, ranked, move, after);
  game.turn_history = [...game.turn_history, move];
  game.move_history = [...game.move_history, {
    player, dice_roll: roll, move_played: move, board_before: board, board_after: after,
    timestamp: new Date().toISOString(), analysis_result: feedback, game_number: game.opening_turns.length,
    score_before: game.score, match_length: game.match_length, cube_value: game.cube_value,
  }];
  game.board_state = after;
  game.current_dice_roll = null;
  if (game.mode === "VS_COMPUTER") {
    game.computer_turn_phase = "IDLE";
    if (player === "BLACK") {
      game.last_computer_move = move;
      game.last_computer_roll = roll;
    } else game.post_move_analysis = feedback;
  }
  if (after.borne_off_counts[player] === 15) {
    const factor = winMultiplier(after, player);
    award(game, player, factor, factor === 3 ? "backgammon" : factor === 2 ? "gammon" : "single", draw);
  } else {
    game.current_turn = other(player);
    game.turn_number++;
  }
}

function answerDouble(game: OfflineGame, accept: boolean, draw: () => number) {
  const from = game.cube_offered_by;
  if (!from) throw Error("No pending double.");
  if (!accept) return award(game, from, 1, "pass", draw);
  game.cube_value *= 2;
  game.cube_owner = other(from);
  game.cube_offered_by = null;
}

function answerResignation(game: OfflineGame, accept: boolean, draw: () => number) {
  const offer = game.resignation_offer;
  if (!offer) throw Error("No pending resignation.");
  game.resignation_offer = null;
  if (accept) {
    game.resignations = [...(game.resignations ?? []), offer];
    award(game, other(offer.player), offer.multiplier, "resignation", draw);
  } else if (offer.player === "BLACK") game.offline.declined = offer.multiplier;
}

function offerResignation(game: OfflineGame, multiplier: 1 | 2, draw: () => number) {
  const player = game.current_turn;
  if (multiplier > 1 && (game.board_state.borne_off_counts[player] ||
      game.score[other(player)] + game.cube_value >= game.match_length))
    throw Error("Only a single can be offered here.");
  game.resignation_offer = {
    player, multiplier, points: multiplier * game.cube_value, dice_roll: game.current_dice_roll,
    game_number: game.opening_turns.length, turn_index: game.turn_history.length,
  };
  if (game.mode === "VS_COMPUTER" && player === "WHITE") {
    if (!acceptsResignation(game, multiplier)) throw Error("The computer declined. Play on or offer a gammon.");
    answerResignation(game, true, draw);
  }
}

// Each action produces one complete snapshot. Keep the roll visible for one step
// before the computer moves, so a reload or a pause cannot roll the dice twice.
export function advanceOffline(current: GameStateResponse, action: Action, draw = die): OfflineGame {
  if (!current.offline || current.mode === "ONLINE_MULTIPLAYER" || current.winner)
    throw Error("This is not an active offline match.");
  const game = {
    ...current, offline: { ...current.offline, revision: current.offline.revision + 1 },
    post_move_analysis: null,
  } as OfflineGame;
  if (action.type === "answerDouble") answerDouble(game, action.accept, draw);
  else if (action.type === "answerResignation") answerResignation(game, action.accept, draw);
  else {
    if (game.resignation_offer || game.cube_offered_by) throw Error("Respond to the pending offer first.");
    const computer = game.mode === "VS_COMPUTER" && game.current_turn === "BLACK";
    if (computer !== (action.type === "computer")) throw Error("Wait for your turn.");
    switch (action.type) {
      case "computer": {
        if (game.current_dice_roll) {
          commit(game, null, draw);
          break;
        }
        const resign = computerResignation(game, game.offline.declined);
        if (resign) offerResignation(game, resign, draw);
        else if (!cubeBlock(game) && cubeDecision(game).double) game.cube_offered_by = "BLACK";
        else {
          game.current_dice_roll = { die_1: draw(), die_2: draw() };
          game.computer_turn_phase = "THINKING";
        }
        break;
      }
      case "roll":
        if (game.current_dice_roll) throw Error("Dice already rolled.");
        game.current_dice_roll = { die_1: draw(), die_2: draw() };
        break;
      case "move":
        commit(game, action.moves, draw);
        break;
      case "double": {
        const blocked = cubeBlock(game);
        if (blocked) throw Error(blocked);
        game.cube_offered_by = game.current_turn;
        if (game.mode === "VS_COMPUTER") answerDouble(game, cubeDecision(game).take, draw);
        break;
      }
      case "resign":
        offerResignation(game, action.multiplier, draw);
    }
  }
  game.cube_block_reason = cubeBlock(game);
  return game;
}
