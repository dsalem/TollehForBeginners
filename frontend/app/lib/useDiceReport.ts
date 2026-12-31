import { useEffect, useMemo, useState } from "react";
import type { PlayerColor } from "./boardAdapter";
import { diceHistory, type DiceHistoryGame, type DiceTurn } from "./diceHistory";
import { verifyDice, type DiceProof, type ObservedRoll } from "./verifyDice";
import type { diceRecord } from "./diceRecord";

type Game = DiceHistoryGame & {
  offline?: object;
  game_id: string;
  dice_proof?: DiceProof | null;
  winner: PlayerColor | null;
  turn_history: DiceTurn[];
};

export type DiceStatus = "pending" | "verified" | "unavailable" | "failed" | "checking" | "offline";

function matches(a: DiceTurn | undefined, b: DiceTurn) {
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
  const { rolls, rollTurns, allMapped } = useMemo(() => diceHistory(game), [game]);

  useEffect(() => {
    if (!game) return;
    if (game.offline) {
      setCheck({ game, status: "offline" });
      return;
    }
    const proof = game.dice_proof ?? null;
    const consistent =
      allMapped &&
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
  }, [game, record, rolls, allMapped]);

  const result = check?.game === game ? check : undefined;
  return {
    rolls,
    rollTurns,
    status: result?.status ?? "checking",
    commitment: result?.commitment,
    clientSeed:
      result?.commitment && result.status !== "failed" ? game?.dice_proof?.client_seed : undefined,
    onDownload: result?.onDownload,
  };
}
