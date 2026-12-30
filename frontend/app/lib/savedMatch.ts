import type { PlayerColor } from "./boardAdapter";

// Keep only the identifiers needed to fetch the last committed position.
// A different API (including local development) has its own games and players.
export type SavedMatch = {
  gameId: string;
  online?: { playerId: string; color: PlayerColor; lobbyCode: string };
};

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function matchStorage(apiBase: string) {
  const key = `tolleh_match_v1:${apiBase}`;

  function load(): SavedMatch | null {
    try {
      const match = JSON.parse(window.localStorage.getItem(key) ?? "null");
      if (typeof match?.gameId !== "string" || !uuid.test(match.gameId)) return null;
      const player = match.online;
      if (player === undefined) return { gameId: match.gameId };
      if (
        typeof player?.playerId !== "string" ||
        !uuid.test(player.playerId) ||
        !["WHITE", "BLACK"].includes(player.color) ||
        typeof player.lobbyCode !== "string" ||
        !/^[A-Z0-9]{6}$/.test(player.lobbyCode)
      ) {
        return null;
      }
      return match;
    } catch {
      return null;
    }
  }

  function save(match: SavedMatch, accountBound = false) {
    // Games listed in Friends can be recovered without this browser.
    // Preserve an existing local game or guest seat when checking a friend’s turn.
    if (accountBound && load()) return;
    try {
      window.localStorage.setItem(key, JSON.stringify(match));
    } catch {
      // Play still works in a tab with storage disabled.
    }
  }

  function forget(gameId: string) {
    try {
      // A newer match may already be open in a different tab.
      if (load()?.gameId === gameId) window.localStorage.removeItem(key);
    } catch {
      // Storage may have become unavailable.
    }
  }

  return { key, load, save, forget };
}
