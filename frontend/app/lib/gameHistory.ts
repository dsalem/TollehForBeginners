import type { BoardState, PlayerColor, TurnMoveResponse } from "./boardAdapter";
import type { GameStateResponse } from "./gameTypes";
import { preserveResults, type RolloutStatus } from "./rollouts.ts";

export type HistoryRecord = {
  game: GameStateResponse;
  color: PlayerColor | null;
  savedAt: number;
  rollouts?: RolloutStatus;
};

type Row = { id: number; scope: string; record: HistoryRecord };
const limit = 20;

// Store only the match response, never lobby, seat or login data. The public
// end-of-match dice proof lets the original device verify its saved receipt.
const fields: (keyof GameStateResponse)[] = [
  "game_id", "offline", "game_results", "rating_result", "opening_turns", "mode",
  "computer_difficulty", "board_state", "current_turn", "computer_turn_phase", "turn_number",
  "current_dice_roll", "match_length", "score", "cube_value", "cube_owner", "cube_offered_by",
  "resignation_offer", "resignations", "is_crawford", "cube_block_reason", "turn_history",
  "move_history", "winner", "last_computer_roll", "last_computer_move", "post_move_analysis",
  "post_game_review",
];

function snapshot(game: GameStateResponse) {
  const copy = Object.fromEntries(fields.filter(k => k in game).map(k => [k, game[k]])) as GameStateResponse;
  if (game.players) {
    copy.players = {};
    for (const color of ["WHITE", "BLACK"] as const) {
      const player = game.players[color];
      if (player) {
        const { id, username, rating } = player;
        copy.players[color] = { id, username, rating };
      }
    }
  }
  if (game.dice_proof) {
    const { version, commitment, client_seed, server_seed, openings } = game.dice_proof;
    copy.dice_proof = { version, commitment, client_seed, server_seed, openings };
  } else if (game.dice_proof === null) copy.dice_proof = null;
  return copy;
}

const color = (value: unknown) => value === "WHITE" || value === "BLACK";
const counts = (value: Record<PlayerColor, number>) =>
  Number.isInteger(value?.WHITE) && Number.isInteger(value?.BLACK);
const board = (value: BoardState) =>
  Array.isArray(value?.points) && value.points.length === 24 &&
  value.points.every(p => Number.isInteger(p?.checker_count) && (p.owner === null || color(p.owner))) &&
  counts(value.bar_counts) && counts(value.borne_off_counts);
const turn = (value: TurnMoveResponse) =>
  color(value?.player) && value?.dice_roll && Array.isArray(value.moves) && value.moves.every(Boolean);

// Isolate damaged entries so a bad snapshot cannot break the history screen.
function valid(record: HistoryRecord) {
  const game = record?.game;
  return Number.isFinite(record?.savedAt) && (record.color === null || color(record.color)) &&
    typeof game?.game_id === "string" && !!game.game_id && color(game.winner) &&
    ["LOCAL", "ONLINE_MULTIPLAYER", "VS_COMPUTER"].includes(game.mode) &&
    counts(game.score) && Number.isInteger(game.match_length) && board(game.board_state) &&
    Array.isArray(game.turn_history) && game.turn_history.every(turn) &&
    Array.isArray(game.move_history) && game.move_history.length === game.turn_history.length &&
    game.move_history.every(entry => color(entry?.player) && entry.dice_roll && turn(entry.move_played) &&
      board(entry.board_before) && board(entry.board_after) &&
      (!entry.analysis_result || (turn(entry.analysis_result.best_move) && turn(entry.analysis_result.your_move) &&
        Number.isFinite(entry.analysis_result.equity_loss) &&
        ["GOOD", "INACCURACY", "ERROR", "BLUNDER"].includes(entry.analysis_result.classification))));
}

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("tolleh-game-history", 1);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(Error("Game history is blocked by another tab."));
    };
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore("matches", { keyPath: "id", autoIncrement: true });
      store.createIndex("scope", "scope");
      store.createIndex("match", ["scope", "record.game.game_id"], { unique: true });
    };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

// Resolve only after commit. A successful request can still be rolled back
// by a later write or a quota failure.
async function transact<T>(mode: IDBTransactionMode, start: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("matches", mode);
      tx.onabort = () => reject(tx.error ?? Error("Game history transaction failed."));
      const request = start(tx.objectStore("matches"));
      tx.oncomplete = () => resolve(request.result);
    });
  } finally {
    db.close();
  }
}

export function createGameHistory(apiBase: string, userId?: string) {
  const scope = JSON.stringify([apiBase, userId ?? null]);

  // IndexedDB serializes writers across tabs. Read, merge and trim in the same
  // transaction. The generated key keeps insertion order even for equal dates.
  async function update(gameId: string, change: (old?: HistoryRecord) => HistoryRecord | null | undefined) {
    await transact("readwrite", store => {
      const found = store.index("match").get([scope, gameId]);
      found.onsuccess = () => {
        const row: Row | undefined = found.result;
        const next = change(row && valid(row.record) ? row.record : undefined);
        if (next === undefined) return;
        if (next === null) {
          if (row) store.delete(row.id);
        } else if (row) {
          store.put({ id: row.id, scope, record: next });
        } else {
          store.add({ scope, record: next });
          const keys = store.index("scope").getAllKeys(scope);
          keys.onsuccess = () => {
            for (const key of keys.result.slice(0, -limit)) store.delete(key);
          };
        }
      };
      return found;
    });
  }

  return {
    async list(): Promise<HistoryRecord[]> {
      const rows: Row[] = await transact("readonly", store => store.index("scope").getAll(scope));
      return rows.reverse().map(row => row.record).filter(valid);
    },
    async save(game: GameStateResponse, color: PlayerColor | null) {
      if (!game.winner) return;
      const record = { game: snapshot(game), color, savedAt: Date.now() };
      if (!valid(record)) throw Error("Invalid completed match.");
      await update(game.game_id, old => old ? { ...old, game: record.game, color } : record);
    },
    cacheRollouts(gameId: string, rollouts: RolloutStatus) {
      return update(gameId, old => old && { ...old, rollouts: preserveResults(old.rollouts, rollouts) });
    },
    remove(gameId: string) {
      return update(gameId, () => null);
    },
  };
}
