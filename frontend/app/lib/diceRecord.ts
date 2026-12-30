import type { DiceProof, ObservedRoll } from "./verifyDice";

export type DiceStart = Pick<DiceProof, "commitment" | "client_seed">;
type RecordOfPlay = {
  gameId: string;
  start: DiceStart;
  rolls: ObservedRoll[];
  failed: boolean;
};

export function deviceSeed() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function sameRoll(a: ObservedRoll, b: ObservedRoll) {
  return (
    a.player === b.player &&
    a.opening === b.opening &&
    a.dice_roll.die_1 === b.dice_roll.die_1 &&
    a.dice_roll.die_2 === b.dice_roll.die_2
  );
}

// Keep the device's own starting receipt and first observation of each roll.
// Never replace either with the server's final claim, including after a reload.
export function diceRecord(api: string) {
  const key = "tolleh_dice_v1:" + api;
  const pending = new Map<string, DiceStart>();
  const memory = new Map<string, RecordOfPlay>();
  // A player may switch between several friends and a computer match.
  // Bound the archive, retaining the original single-match key as a fallback.
  const archive = key + ":rooms:";
  const limit = 32;

  function remember<T>(cache: Map<string, T>, id: string, data: T) {
    cache.delete(id);
    cache.set(id, data);
    const oldest = cache.keys().next().value;
    if (cache.size > limit && oldest !== undefined) cache.delete(oldest);
  }

  function store(id: string, data: DiceStart | RecordOfPlay) {
    try {
      const storage = window.localStorage;
      const recent: string[] = JSON.parse(storage.getItem(archive) ?? "[]");
      const next = [id, ...recent.filter((item) => item !== id)];
      storage.setItem(archive + id, JSON.stringify(data));
      storage.setItem(archive, JSON.stringify(next.slice(0, limit)));
      for (const old of next.slice(limit)) storage.removeItem(archive + old);
    } catch {
      // Receipt remains available in this tab.
    }
  }

  function rememberHost(code: string, start: DiceStart) {
    remember(pending, code, start);
    store("invite:" + code, start);
  }

  function restoreHost(code: string, gameId: string, sharedSeed?: string) {
    if (!sharedSeed || load(gameId)) return;
    let start = pending.get(code);
    if (!start) {
      try {
        start = JSON.parse(window.localStorage.getItem(archive + "invite:" + code) ?? "null");
      } catch {
        return;
      }
    }
    if (start && typeof start.commitment === "string" && typeof start.client_seed === "string") {
      pin(gameId, { commitment: start.commitment, client_seed: start.client_seed + ":" + sharedSeed.split(":")[1] });
      pending.delete(code);
      try {
        window.localStorage.removeItem(archive + "invite:" + code);
      } catch {
        // The local receipt remains usable in memory.
      }
    }
  }

  function load(gameId: string): RecordOfPlay | null {
    const known = memory.get(gameId);
    if (known) return known;
    try {
      const saved = JSON.parse(window.localStorage.getItem(archive + "game:" + gameId)
        ?? window.localStorage.getItem(key) ?? "null");
      if (saved?.gameId !== gameId || !saved.start || !Array.isArray(saved.rolls)) return null;
      if (!saved.rolls.every((r: ObservedRoll) => r?.dice_roll)) return null;
      remember(memory, gameId, saved);
      return saved;
    } catch {
      return null;
    }
  }

  function save(record: RecordOfPlay) {
    remember(memory, record.gameId, record);
    store("game:" + record.gameId, record);
  }

  function pin(gameId: string, start: DiceStart) {
    if (!load(gameId)) save({ gameId, start, rolls: [], failed: false });
  }

  function observe(
    gameId: string,
    proof: DiceProof | null,
    rolls: ObservedRoll[],
    finished: boolean,
    consistent = true,
  ) {
    const record = load(gameId);
    if (!record || record.failed) return record;
    const failed =
      !consistent ||
      !proof ||
      proof.version !== 1 ||
      record.start.commitment !== proof.commitment ||
      record.start.client_seed !== proof.client_seed ||
      (finished ? !proof.server_seed : proof.server_seed !== null) ||
      (finished && record.rolls.length > rolls.length) ||
      rolls.some((r, i) => i < record.rolls.length && !sameRoll(record.rolls[i], r));
    // A delayed poll can be a shorter prefix of the current game.
    if (failed || rolls.length > record.rolls.length) {
      const updated = { ...record, failed, rolls: failed ? record.rolls : rolls };
      save(updated);
      return updated;
    }
    return record;
  }

  return { pin, observe, rememberHost, restoreHost };
}
