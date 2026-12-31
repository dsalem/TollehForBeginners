"use client";

import { useState } from "react";
import type { GameStateResponse } from "../lib/gameTypes";
import type { PlayerColor } from "../lib/boardAdapter";
import MoveSequence from "./MoveSequence";

type Props = {
  turns: GameStateResponse["move_history"];
  mistakes: number[];
  selected: number | null;
  name: (player: PlayerColor) => string;
  onSelect: (index: number, filtered: boolean) => void;
};

const grade = { GOOD: "Good", INACCURACY: "Slip", ERROR: "Error", BLUNDER: "Blunder" };

export default function TurnHistory({ turns, mistakes, selected, name, onSelect }: Props) {
  const [filtered, setFiltered] = useState(false);
  const indices = filtered ? mistakes : turns.map((_, i) => i);
  return (
    <>
      <div className="history-filter" role="group" aria-label="Filter match review">
        <button aria-pressed={!filtered} onClick={() => setFiltered(false)}>All turns ({turns.length})</button>
        <button aria-pressed={filtered} onClick={() => setFiltered(true)}>Mistakes ({mistakes.length})</button>
      </div>
      <div className="log" key={String(filtered)}>
        {!indices.length && <p>No mistakes yet.</p>}
        {indices.map(i => {
          const { timestamp, player, move_played, dice_roll, analysis_result } = turns[i];
          return (
            <button key={timestamp + i} aria-pressed={selected === i} onClick={() => onSelect(i, filtered)}>
              <b>{i + 1}. {name(player)} · {dice_roll.die_1}–{dice_roll.die_2}</b>
              <MoveSequence turn={move_played} />
              {analysis_result && <small>{grade[analysis_result.classification]}
                {analysis_result.classification !== "GOOD" && ` −${analysis_result.equity_loss.toFixed(3)}`}
              </small>}
            </button>
          );
        })}
      </div>
    </>
  );
}
