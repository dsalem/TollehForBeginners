import { useEffect, useMemo, useState } from "react";
import type { DiceRoll, PlayerColor } from "./boardAdapter";
import { verifyDice, type DiceProof, type ObservedRoll } from "./verifyDice";
import type { diceRecord } from "./diceRecord";

type Turn = { player: PlayerColor; dice_roll: DiceRoll };
type Game = {
  game_id: string;
  current_dice_roll: DiceRoll | null;
  current_turn: PlayerColor;
  dice_proof?: DiceProof | null;
  opening_turns?: number[];
  winner: PlayerColor | null;
  move_history: (Turn & { move_played: Turn & { moves: unknown[] } })[];
  turn_history: Turn[];
};

export type DiceStatus = "pending" | "verified" | "unavailable" | "failed" | "checking";

function matches(a: Turn | undefined, b: Turn) {
  return (
    a?.player === b.player &&
    a.dice_roll.die_1 === b.dice_roll.die_1 &&
    a.dice_roll.die_2 === b.dice_roll.die_2
  );
}

function download(game_id: string, start: object, proof: DiceProof, rolls: ObservedRoll[]) {
  // The receipt is intentionally independent of account, seat and lobby IDs.
  const json = JSON.stringify({ game_id, start, proof, rolls }, null, 2);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  link.download = "tolleh-dice-" + game_id + ".json";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

export function useDiceReport(game: Game | null, record: ReturnType<typeof diceRecord>) {
  const [check, setCheck] = useState<{
    game: Game;
    status: DiceStatus;
    commitment?: string;
    onDownload?: () => void;
  }>();
  const { rolls, passes } = useMemo(() => {
    const rolls: ObservedRoll[] = [];
    const passes = new Set<number>();
    if (game) {
      const openings = new Set(game.opening_turns ?? [0]);
      game.move_history.forEach(({ player, dice_roll, move_played }, i) => {
        rolls.push({ player, dice_roll, opening: openings.has(i) });
        if (!move_played.moves.length) passes.add(i);
      });
      if (game.current_dice_roll) {
        rolls.push({
          player: game.current_turn,
          dice_roll: game.current_dice_roll,
          opening: openings.has(rolls.length),
        });
      }
    }
    return { rolls, passes };
  }, [game]);

  useEffect(() => {
    if (!game) return;
    const proof = game.dice_proof ?? null;
    const consistent =
      game.move_history.length === game.turn_history.length &&
      game.move_history.every(
        (t, i) => matches(t.move_played, t) && matches(game.turn_history[i], t),
      ) &&
      (!game.winner || !game.current_dice_roll) &&
      JSON.stringify(game.opening_turns) === JSON.stringify(proof?.openings);
    const observed = record.observe(game.game_id, proof, rolls, !!game.winner, consistent);
    const commitment = observed?.start.commitment;
    if (!observed || observed.failed || !proof || !game.winner) {
      const status = !observed ? "unavailable" : observed.failed || !proof ? "failed" : "pending";
      setCheck({ game, status, commitment });
      return;
    }
    let cancelled = false;
    verifyDice(proof, observed.rolls)
      .then((valid) => {
        if (cancelled) return;
        setCheck({
          game,
          commitment,
          status: valid ? "verified" : "failed",
          onDownload: valid
            ? () => download(game.game_id, observed.start, proof, observed.rolls)
            : undefined,
        });
      })
      .catch(() => {
        if (!cancelled) setCheck({ game, commitment, status: "unavailable" });
      });
    return () => {
      cancelled = true;
    };
  }, [game, record, rolls]);

  const result = check?.game === game ? check : undefined;
  return {
    rolls,
    passes,
    status: result?.status ?? "checking",
    commitment: result?.commitment,
    clientSeed:
      result?.commitment && result.status !== "failed" ? game?.dice_proof?.client_seed : undefined,
    onDownload: result?.onDownload,
  };
}
