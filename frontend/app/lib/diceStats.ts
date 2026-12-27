import type { PlayerColor } from "./boardAdapter";
import type { ObservedRoll } from "./verifyDice";

type SideStats = {
  rolls: number;
  doubles: number;
  average: number | null;
  faces: number[];
};

// Recompute from the canonical rolls, including passes and any current roll.
// A replay, a die swap or a repeated state update must never add another roll.
export function diceStats(rolls: readonly ObservedRoll[]): Record<PlayerColor, SideStats> {
  function forSide(player: PlayerColor): SideStats {
    const faces = [0, 0, 0, 0, 0, 0];
    let count = 0;
    let doubles = 0;
    let sum = 0;
    for (const roll of rolls) {
      // Opening dice belong to different players, and ties are rerolled.
      if (roll.opening || roll.player !== player) continue;
      const { die_1, die_2 } = roll.dice_roll;
      count++;
      if (die_1 === die_2) doubles++;
      faces[die_1 - 1]++;
      faces[die_2 - 1]++;
      sum += die_1 + die_2;
    }
    return { rolls: count, doubles, average: count ? sum / count : null, faces };
  }

  return { WHITE: forSide("WHITE"), BLACK: forSide("BLACK") };
}
