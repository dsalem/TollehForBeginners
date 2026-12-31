"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { PlayerColor } from "../lib/boardAdapter";
import type { RollTurn } from "../lib/diceHistory";
import { diceStats } from "../lib/diceStats";
import type { ObservedRoll } from "../lib/verifyDice";
import styles from "./DiceReport.module.css";

const verification = {
  offline: [
    "Rolled on this device",
    "This offline match uses local dice. Server verification and luck analysis are unavailable.",
  ],
  pending: [
    "Verification at match end",
    "The server locked in its random number before your device added its own. Your device checks every roll when the match ends.",
  ],
  checking: [
    "Checking rolls…",
    "Your device is comparing the recorded rolls with the match proof.",
  ],
  verified: [
    "Rolls verified",
    "Your device checked the server’s starting commitment and reproduced the recorded rolls.",
  ],
  unavailable: [
    "Verification unavailable",
    "This match may predate verification, or this device may be missing the starting record.",
  ],
  failed: [
    "Verification failed",
    "The match proof or roll history did not match the record on this device.",
  ],
};
const players = ["WHITE", "BLACK"] as const;

type Props = {
  rolls: ObservedRoll[];
  names: Record<PlayerColor, string>;
  rollTurns: RollTurn[];
  live: boolean;
  status: keyof typeof verification;
  commitment?: string;
  clientSeed?: string;
  renderLuck: (index: number, label: ReactNode) => ReactNode;
  onDownload?: () => void;
  onClose: () => void;
  onReview?: (index: number) => void;
};

export default function DiceReport({
  rolls,
  names,
  rollTurns,
  live,
  status,
  commitment,
  clientSeed,
  renderLuck,
  onDownload,
  onClose,
  onReview,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const close = () => {
    dialog.current?.close();
    onClose();
  };
  const stats = diceStats(rolls);
  const playerName = (player: PlayerColor) => (
    <span className={styles.player} data-color={player}>
      {names[player]}
    </span>
  );
  const [title, explanation] = verification[status];

  return (
    <dialog
      ref={dialog}
      className={styles.report}
      aria-labelledby="dice-report-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id="dice-report-title">Dice report</h2>
        <button type="button" onClick={close} aria-label="Close dice report">
          ×
        </button>
      </header>
      <div className={styles.body}>
        <div className={styles.proof} data-status={status}>
          <div role="status">
            <strong>{title}</strong>
            <p>{explanation}</p>
          </div>
          {commitment && (
            <details>
              <summary>Starting commitment</summary>
              <code>{commitment}</code>
              {clientSeed && (
                <>
                  <p>
                    {clientSeed.includes(":")
                      ? "Device values in host and guest order"
                      : "Device value"}
                  </p>
                  <code>{clientSeed}</code>
                </>
              )}
            </details>
          )}
          {onDownload && (
            <button type="button" onClick={onDownload}>
              Download proof
            </button>
          )}
        </div>

        <section>
          <h3>Dice statistics</h3>
          <table aria-label="Roll statistics">
            <thead>
              <tr>
                <th scope="col">This match</th>
                {players.map((p) => (
                  <th scope="col" key={p}>
                    {playerName(p)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Rolls</th>
                {players.map((p) => (
                  <td key={p}>{stats[p].rolls}</td>
                ))}
              </tr>
              <tr>
                <th scope="row">Doubles</th>
                {players.map((p) => {
                  const { rolls, doubles } = stats[p];
                  return (
                    <td key={p}>
                      {doubles}
                      {rolls > 0 && <small> ({((100 * doubles) / rolls).toFixed(1)}%)</small>}
                    </td>
                  );
                })}
              </tr>
              <tr>
                <th scope="row">Average sum</th>
                {players.map((p) => (
                  <td key={p}>{stats[p].average?.toFixed(2) ?? "—"}</td>
                ))}
              </tr>
            </tbody>
          </table>
          <p>
            Over many rolls, expect a sum of 7 on average and 16.7% doubles. Short matches can vary
            widely.
          </p>
          <table aria-label="Number of times each face appeared">
            <thead>
              <tr>
                <th scope="col">Face counts</th>
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <th key={n} scope="col">
                    {n}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {players.map((p) => (
                <tr key={p}>
                  <th scope="row">{playerName(p)}</th>
                  {stats[p].faces.map((count, i) => (
                    <td key={i}>{count}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            Passes and rolls before resignation count. Each opening roll uses one die per side,
            so we exclude it from both tables.
          </p>
        </section>

        <section>
          <h3>Roll history</h3>
          {rollTurns.some(Boolean) && status !== "offline" && (
            <p>
              {onReview
                ? "Select a completed turn to see the position, then choose Luck for the odds."
                : "Select a completed turn to see the odds from that position."}
            </p>
          )}
          <ol className={styles.history}>
            {rolls.map(({ player, dice_roll, opening }, i) => {
              const current = live && i === rolls.length - 1;
              const turn = rollTurns[i];
              const badges = [
                opening && "Opening",
                turn?.pass && "Pass",
                current ? "Live" : !turn && "Resigned",
              ];
              const row = (
                <>
                  <span>#{i + 1}</span>
                  {playerName(player)}
                  <b>
                    {dice_roll.die_1}–{dice_roll.die_2}
                  </b>
                  <small>{badges.filter(Boolean).join(" · ")}</small>
                </>
              );
              return (
                <li key={i}>
                  {!turn || (status === "offline" && !onReview) ? (
                    <div>{row}</div>
                  ) : onReview ? (
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        onReview(turn.index);
                      }}
                    >
                      {row}
                      <span aria-hidden="true">›</span>
                    </button>
                  ) : (
                    renderLuck(
                      turn.index,
                      <>
                        {row}
                        <span aria-hidden="true">›</span>
                      </>,
                    )
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      </div>
    </dialog>
  );
}
