import type { DiceRoll, PlayerColor } from "./boardAdapter";

export type DiceProof = {
  version: 1;
  commitment: string;
  client_seed: string;
  server_seed: string | null;
  openings: number[];
};

export type ObservedRoll = {
  player: PlayerColor;
  dice_roll: DiceRoll;
  opening: boolean;
};

const clientSeed = /^[0-9a-f]{64}(?::[0-9a-f]{64})?$/;
const serverSeed = /^[0-9a-f]{64}$/;

async function replayRoll(
  key: CryptoKey,
  seed: string,
  turn: number,
  opening: boolean,
): Promise<[number, number]> {
  const encoder = new TextEncoder();
  for (let attempt = 0; ; attempt++) {
    const input = encoder.encode(`tolleh:v1:${seed}:${turn}:${attempt}`);
    const digest = await crypto.subtle.sign("HMAC", key, input);
    // Exactly 42 byte values per face. Keep all doubles except tied roll-offs.
    const bytes = new Uint8Array(digest).filter((value) => value < 252);
    if (bytes.length < 2) continue;
    const a = (bytes[0] % 6) + 1;
    const b = (bytes[1] % 6) + 1;
    if (!opening || a !== b) return [a, b];
  }
}

// Replay a completed match using only its proof and the recorded, unswapped
// rolls. The caller separately pins the pre-game commitment and client seed.
export async function verifyDice(
  proof: DiceProof,
  rolls: readonly ObservedRoll[],
): Promise<boolean> {
  if (
    proof?.version !== 1 ||
    typeof proof.server_seed !== "string" ||
    !serverSeed.test(proof.server_seed) ||
    typeof proof.client_seed !== "string" ||
    !clientSeed.test(proof.client_seed) ||
    !Array.isArray(proof.openings) ||
    proof.openings[0] !== 0 ||
    !Array.isArray(rolls) ||
    !rolls.length
  )
    return false;

  const raw = Uint8Array.from(proof.server_seed.match(/../g)!, (pair) => parseInt(pair, 16));
  const hash = await crypto.subtle.digest("SHA-256", raw);
  const commitment = Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (commitment !== proof.commitment) return false;
  const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);

  let openingIndex = 0;
  let player: PlayerColor = "WHITE";
  for (let i = 0; i < rolls.length; i++) {
    const roll = rolls[i];
    const opening = proof.openings[openingIndex] === i;
    if (roll?.opening !== opening) return false;
    let [a, b] = await replayRoll(key, proof.client_seed, i, opening);
    if (opening) {
      openingIndex++;
      // White rolls first, Black second. The log stores the higher die first.
      player = a > b ? "WHITE" : "BLACK";
      if (a < b) [a, b] = [b, a];
    }
    if (roll.player !== player || roll.dice_roll?.die_1 !== a || roll.dice_roll.die_2 !== b) {
      return false;
    }
    player = player === "WHITE" ? "BLACK" : "WHITE";
  }
  // A duplicate, out-of-order or out-of-bounds opening can't be consumed.
  return openingIndex === proof.openings.length;
}
