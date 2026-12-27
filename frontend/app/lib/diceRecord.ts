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
  let memory: RecordOfPlay | null = null;

  function load(gameId: string): RecordOfPlay | null {
    if (memory?.gameId === gameId) return memory;
    try {
      const saved = JSON.parse(window.localStorage.getItem(key) ?? "null");
      if (saved?.gameId !== gameId || !saved.start || !Array.isArray(saved.rolls)) return null;
      if (!saved.rolls.every((r: ObservedRoll) => r?.dice_roll)) return null;
      return (memory = saved);
    } catch {
      return null;
    }
  }

  function save(record: RecordOfPlay) {
    memory = record;
    try {
      window.localStorage.setItem(key, JSON.stringify(record));
    } catch {
      // Verification still works in the same tab without storage.
    }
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

  return { pin, observe };
}
