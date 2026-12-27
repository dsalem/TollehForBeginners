"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { DiceRoll } from "../lib/boardAdapter";
import styles from "./DiceReport.module.css";

type Luck = {
  opening: boolean;
  total: number;
  events: { kind: string; label: string; count: number; available: boolean; played: boolean }[];
};

type Props = {
  turn: number;
  player: string;
  dice: DiceRoll;
  path: string;
  request: (path: string) => Promise<Luck>;
  children?: ReactNode;
};

// Only ask the server for the selected position. It enumerates legal plays
// for every possible pair, which would be expensive for an entire match.
export default function LuckAnalysis({ turn, player, dice, path, request, children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  const [result, setResult] = useState<Luck | null>(null);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const show = async () => {
    setOpen(true);
    if (result || pending.current) return;
    pending.current = true;
    setFailed(false);
    try {
      setResult(await request(path));
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
    }
  };

  return (
    <>
      <button type="button" onClick={show} aria-haspopup="dialog" title="Luck analysis">
        {children ?? "Luck"}
      </button>
      {open && (
        <dialog
          ref={dialog}
          className={styles.report}
          aria-labelledby={heading}
          onClose={() => setOpen(false)}
        >
          <header>
            <h2 id={heading}>Luck analysis</h2>
            <button onClick={() => dialog.current?.close()} aria-label="Close luck analysis">
              ×
            </button>
          </header>
          <div className={styles.body}>
            <strong>
              Turn {turn} · {player} · {dice.die_1}–{dice.die_2}
            </strong>
            {result ? (
              <>
                <h3>What could the dice do?</h3>
                <p>
                  From this position, how many rolls allowed each play?
                  {result.opening && " Opening ties are rerolled, leaving 30 outcomes."}
                </p>
                <ul className={styles.odds}>
                  {result.events.map(({ kind, label, count, available, played }) => (
                    <li key={kind + label}>
                      <b>{label}</b>
                      <b>{((100 * count) / result.total).toFixed(1)}%</b>
                      <div>
                        <i style={{ width: (100 * count) / result.total + "%" }} />
                      </div>
                      <small>
                        {played
                          ? kind === "pass"
                            ? "Had to pass"
                            : "Played"
                          : available
                            ? "Possible, unused"
                            : "Unavailable on this roll"}
                      </small>
                      <small>
                        {count} of {result.total} rolls
                      </small>
                    </li>
                  ))}
                </ul>
                <p>
                  A roll can allow several plays. These are the chances of each opportunity before
                  rolling, independent of the move grade.
                </p>
              </>
            ) : failed ? (
              <p role="alert">
                Couldn’t load this turn. <button onClick={show}>Try again</button>
              </p>
            ) : (
              <p role="status">Checking every possible roll…</p>
            )}
          </div>
        </dialog>
      )}
    </>
  );
}
