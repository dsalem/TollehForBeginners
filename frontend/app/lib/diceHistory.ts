import type { DiceRoll, PlayerColor } from "./boardAdapter";
import type { ObservedRoll } from "./verifyDice";

export type DiceTurn = { player: PlayerColor; dice_roll: DiceRoll };
export type DiceHistoryGame = {
  current_dice_roll: DiceRoll | null;
  current_turn: PlayerColor;
  opening_turns?: number[];
  move_history: (DiceTurn & { move_played: DiceTurn & { moves: unknown[] } })[];
  resignations?: { turn_index: number; player: PlayerColor; dice_roll: DiceRoll | null }[];
};

export type RollTurn = { index: number; pass: boolean } | null;

export function diceHistory(game: DiceHistoryGame | null) {
  const rolls: ObservedRoll[] = [];
  // Keep review links separate from the raw rolls saved in the device receipt.
  const rollTurns: RollTurn[] = [];
  if (!game) return { rolls, rollTurns, allMapped: true };

  const openings = new Set(game.opening_turns ?? [0]);
  const append = (player: PlayerColor, dice_roll: DiceRoll, turn: RollTurn = null) => {
    rolls.push({ player, dice_roll, opening: openings.has(rolls.length) });
    rollTurns.push(turn);
  };

  // A resignation can consume a roll without completing a checker turn.
  // Consecutive games can even end on their opening roll at the same index.
  const resignations = game.resignations ?? [];
  let next = 0;
  for (let index = 0; index <= game.move_history.length; index++) {
    while (resignations[next]?.turn_index === index) {
      const { player, dice_roll } = resignations[next++];
      if (dice_roll) append(player, dice_roll);
    }
    const turn = game.move_history[index];
    if (turn) {
      append(turn.player, turn.dice_roll, { index, pass: !turn.move_played.moves.length });
    }
  }
  if (game.current_dice_roll) append(game.current_turn, game.current_dice_roll);
  return { rolls, rollTurns, allMapped: next === resignations.length };
}
