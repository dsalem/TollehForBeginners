import type { OfflineGame } from "./offlineMatch";
import { applyTurn, initialBoard } from "./offlineRules.ts";

const key = "tolleh_offline_match_v1";

// Keep one copy of each turn and its grade. Rebuild the review boards only
// when resuming, so long matches don't write two 24-point boards per turn.
function serialize(game: OfflineGame) {
  const move_history = game.move_history.map(entry => ({
    timestamp: entry.timestamp, score_before: entry.score_before, game_number: entry.game_number,
    cube_value: entry.cube_value,
    analysis_result: entry.analysis_result && { ...entry.analysis_result, your_move: undefined },
  }));
  return JSON.stringify({ ...game, move_history });
}

function readSnapshot() {
  return JSON.parse(window.localStorage.getItem(key) ?? "null");
}

function load(): OfflineGame | null {
  try {
    const game: OfflineGame = readSnapshot();
    const face = (n: number) => Number.isInteger(n) && n >= 1 && n <= 6;
    if (game?.offline?.version !== 1 || !game.game_id?.startsWith("offline-") || game.winner ||
      !Number.isSafeInteger(game.offline.revision) || game.offline.revision < 0 ||
      (game.current_dice_roll !== null && (!face(game.current_dice_roll.die_1) || !face(game.current_dice_roll.die_2))) ||
      ![1, 2, 4, 8, 16].includes(game.cube_value) ||
      (game.mode === "VS_COMPUTER" && !["BEGINNER", "INTERMEDIATE", "ADVANCED", "EXPERT"].includes(game.computer_difficulty ?? "")) ||
      !["LOCAL", "VS_COMPUTER"].includes(game.mode) ||
      !["WHITE", "BLACK"].includes(game.current_turn) ||
      ![1, 3, 5, 7, 9].includes(game.match_length) || !game.score ||
      !Array.isArray(game.opening_turns) || game.opening_turns[0] !== 0 || !Array.isArray(game.game_results) ||
      game.game_results.length !== game.opening_turns.length - 1 || !Array.isArray(game.resignations) ||
      !Array.isArray(game.move_history) || !Array.isArray(game.turn_history) || game.move_history.length !== game.turn_history.length ||
      game.board_state?.points?.length !== 24 ||
      !game.board_state.points.every(p => Number.isInteger(p?.checker_count) && p.checker_count >= 0 &&
        (p.checker_count ? p.owner === "WHITE" || p.owner === "BLACK" : p.owner === null)))
      return null;
    for (const player of ["WHITE", "BLACK"] as const) {
      if (!Number.isInteger(game.score[player]) || game.score[player] < 0 || game.score[player] >= game.match_length) return null;
      const board = game.board_state;
      if (![board.borne_off_counts[player], board.bar_counts[player]].every(n => Number.isInteger(n) && n >= 0)) return null;
      const total = board.points.reduce((n, p) => n + (p.owner === player ? p.checker_count : 0), 0);
      if (total + board.borne_off_counts[player] + board.bar_counts[player] !== 15) return null;
    }
    let board = initialBoard();
    for (const [index, entry] of game.move_history.entries()) {
      if (index && entry.game_number !== game.move_history[index - 1].game_number) board = initialBoard();
      const turn = game.turn_history[index];
      if (!turn || !face(turn.dice_roll.die_1) || !face(turn.dice_roll.die_2) ||
          !Array.isArray(turn.moves) || !["WHITE", "BLACK"].includes(turn.player)) return null;
      entry.board_before = board;
      board = applyTurn(board, turn);
      entry.board_after = board;
      entry.match_length = game.match_length;
      entry.player = turn.player;
      entry.dice_roll = turn.dice_roll;
      entry.move_played = turn;
      if (entry.analysis_result) entry.analysis_result.your_move = turn;
    }
    return game;
  } catch {
    return null;
  }
}

// Save synchronously before exposing new dice or handing control to the next
// player. A stale tab must not overwrite a newer turn or delete a replacement.
function commit(game: OfflineGame): boolean {
  try {
    if (game.offline.revision > 0) {
      const previous = readSnapshot();
      if (previous?.game_id !== game.game_id || previous.offline.revision !== game.offline.revision - 1)
        return false;
    }
    if (game.winner) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, serialize(game));
    return true;
  } catch {
    // A full or disabled store should leave the match playable in memory.
    return false;
  }
}

export const offlineSave = { key, load, commit };
