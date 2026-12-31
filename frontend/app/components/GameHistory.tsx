"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createGameHistory, type HistoryRecord } from "../lib/gameHistory";
import type { GameStateResponse } from "../lib/gameTypes";
import type { PlayerColor } from "../lib/boardAdapter";
import { createReviewTracker, type Tracker } from "../lib/reviewTracker";
import { pending, rolloutSummary, type ReviewRequest } from "../lib/rollouts";
import styles from "./Reviews.module.css";

export function useFinishedReview(
  api: string, request: ReviewRequest, userId: string | undefined,
  game: GameStateResponse | null, color: PlayerColor | null, reopened: HistoryRecord | null,
) {
  const tracker = useMemo(() => createReviewTracker(createGameHistory(api, userId), request), [api, userId, request]);
  useEffect(() => () => tracker.stop(), [tracker]);
  const [saved, setSaved] = useState<{ id: string; ok: boolean }>();
  const owner = useRef<Tracker | null>(null);
  const finished = game?.winner ? game : null;
  const review = finished && !finished.offline && finished.move_history.length
    ? tracker.review(finished.game_id, reopened?.rollouts) : null;
  useEffect(() => {
    if (!finished) {
      owner.current = null;
      return;
    }
    // A sign-in or sign-out in another tab must not copy a completed match
    // into the new account's archive.
    if (owner.current && owner.current !== tracker) return;
    owner.current = tracker;
    if (reopened) {
      review?.watch();
      return;
    }
    // Only save to the seat owner's history for a signed-in match.
    if (finished.mode === "ONLINE_MULTIPLAYER" &&
        (!color || (finished.players?.[color] && finished.players[color]?.id !== userId))) return;
    let current = true;
    const id = finished.game_id;
    void tracker.archive.save(finished, color).then(
      () => { if (current) setSaved({ id, ok: true }); },
      () => { if (current) setSaved({ id, ok: false }); },
    );
    // IndexedDB serializes the initial save before subsequent cache updates.
    // Poll independently so immediately starting a new game never cancels it.
    review?.watch();
    return () => { current = false; };
  }, [tracker, review, finished, reopened, userId, color]);
  const saveStatus = reopened || (saved?.id === finished?.game_id && saved?.ok) ? "saved"
    : saved && saved.id === finished?.game_id ? "failed" : "saving";
  return { tracker, review, saveStatus } as const;
}

type Props = {
  tracker: Tracker;
  openGame: (record: HistoryRecord) => void;
  disabled: boolean;
};

export function GameHistory({ tracker, openGame, disabled }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [records, setRecords] = useState<HistoryRecord[]>();
  const [error, setError] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const el = dialog.current!;
    el.showModal();
    let current = true;
    void tracker.archive.list().then(
      list => { if (current) setRecords(list); },
      () => { if (current) setError(true); },
    );
    return () => { current = false; el.close(); };
  }, [open, tracker]);
  async function remove(id: string) {
    if (!window.confirm("Remove this saved review from this browser? Your stats will stay the same.")) return;
    try {
      await tracker.archive.remove(id);
      tracker.forget(id);
      setRecords(list => list?.filter(row => row.game.game_id !== id));
    } catch {
      setError(true);
    }
  }
  return <>
    <button className={styles.historyButton} disabled={disabled} aria-haspopup="dialog"
      onClick={() => { setRecords(undefined); setError(false); setOpen(true); }}>
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M3.5 5v5h5M4 10a8.5 8.5 0 1 1 .7 6M12 7v5l3 2" />
      </svg>
      Game history <span aria-hidden>›</span>
    </button>
    {open && <dialog className={styles.dialog} ref={dialog} aria-label="Game history" onCancel={() => setOpen(false)}>
      <header>
        <div><small>Saved on this device</small><h2>Game history</h2></div>
        <button onClick={() => setOpen(false)}>Close</button>
      </header>
      <section className={styles.content}>
        {error && <p role="alert">Couldn’t access game history. Check browser storage.</p>}
        {!error && !records && <p>Loading saved matches…</p>}
        {records?.length === 0 && <p>Finish a match to save it here and review any turn, including good plays.</p>}
        {records?.map(record => <HistoryRow key={record.game.game_id} record={record}
          tracker={tracker} openGame={openGame} remove={remove} />)}
        <small>This browser keeps the latest 20 finished matches for each account and for guests.
          Open pending results within seven days. Clearing site data removes saved reviews.</small>
      </section>
    </dialog>}
  </>;
}

function HistoryRow({ record, tracker, openGame, remove }: Omit<Props, "disabled"> & {
  record: HistoryRecord; remove: (id: string) => void;
}) {
  const { game, color, savedAt } = record;
  const review = tracker.review(game.game_id, record.rollouts);
  const { report, error } = useSyncExternalStore(review.subscribe, review.read, review.read);
  useEffect(() => {
    if (!game.offline && game.move_history.length && (!record.rollouts || record.rollouts.turns.some(pending)))
      review.watch();
  }, [review, game, record.rollouts]);
  const other = color === "BLACK" ? "WHITE" : "BLACK";
  const title = game.mode === "LOCAL" ? "Local" : game.mode === "VS_COMPUTER"
    ? "Computer" : game.players?.[other] ? "@" + game.players[other]?.username : "Online";
  const score = game.score[color ?? "WHITE"] + "–" + game.score[other];
  const label = color ? (game.winner === color ? "Won" : "Lost") : game.winner === "WHITE" ? "White won" : "Black won";
  const progress = error ? "Saved review" : rolloutSummary(report);
  return <article className={styles.historyRow}>
    <button className={styles.match} onClick={() => openGame({ ...record, rollouts: report })}>
      <span><b>{title}</b><strong>{label} · {score}</strong></span>
      <small>{new Date(savedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
        {" · "}{game.move_history.length} {game.move_history.length === 1 ? "turn" : "turns"}</small>
      <span className={styles.progress}>{game.offline ? "Offline review" : progress || "Review match"} ›</span>
    </button>
    <button aria-label={`Remove saved match against ${title}`} title="Remove from history"
      onClick={() => remove(game.game_id)}>×</button>
  </article>;
}
