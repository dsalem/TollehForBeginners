"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { TurnMoveResponse } from "../lib/boardAdapter";
import type { GameStateResponse } from "../lib/gameTypes";
import type { Review } from "../lib/reviewTracker";
import MoveSequence from "./MoveSequence";
import { candidateTurn, pending, rolloutSummary, rolloutVerdict, type RolloutResult } from "../lib/rollouts";
import styles from "./Reviews.module.css";

function Feedback({ review }: { review: Review }) {
  const { error, cacheFailed } = useSyncExternalStore(review.subscribe, review.read, review.read);
  return <>
    {error && <p role="alert">{error} <button onClick={() => review.watch()}>Refresh</button></p>}
    {cacheFailed && <p role="alert">Couldn’t save the latest comparison on this device.</p>}
  </>;
}

export function RolloutSummary({ review, game, select }: {
  review: Review;
  game: GameStateResponse;
  select: (index: number) => void;
}) {
  const { report, error, cacheFailed } = useSyncExternalStore(review.subscribe, review.read, review.read);
  const turns = report?.turns.filter(t => t.state !== "forced" && game.move_history[t.index]) ?? [];
  const hasChoice = game.move_history.some((turn, i) => turn.move_played.moves.length &&
    turn.analysis_result?.choice_count !== 1 && !report?.turns.some(t => t.index === i && t.state === "forced"));
  if (!hasChoice) return null;
  const ready = turns.filter(t => t.state === "done").length;
  return <details>
    <summary>Rollout analysis
      <small>{cacheFailed ? "Couldn’t save" : error ? "Check status" : rolloutSummary(report)}</small>
    </summary>
    <div className={styles.summary}>
      <Feedback review={review} />
      {turns.length ? <>
        {turns.some(pending) && <progress aria-label="Rollouts complete" max={turns.length} value={ready} />}
        <div className={styles.turns}>
          {turns.map(t =>
            <button key={t.index} onClick={() => select(t.index)} data-ready={t.state === "done"}>
              Turn {t.index + 1} {t.state === "done" ? "✓" : t.state === "failed" ? "!" : "…"}
            </button>)}
        </div>
        <small>{turns.some(pending) && !error
          ? "Start another match anytime. Open Game history within seven days to check back."
          : "Select a turn to compare the plays."}</small>
      </> : !error && <small>{report ? "Choose a turn in review to request a rollout." : "Checking for results…"}</small>}
    </div>
  </details>;
}

type Turn = GameStateResponse["move_history"][number];
function Comparison({ result, turn, replay }: {
  result: RolloutResult; turn: Turn; replay: (move: TurnMoveResponse) => void;
}) {
  return <>
    <div className={styles.verdict}>
      <h3>{rolloutVerdict(result)}</h3>
      <p>Estimated chance to win the {result.basis} · {result.trials.toLocaleString()} simulations per play</p>
    </div>
    {result.candidates.map((c, i) => (
      <div key={i} className={styles.candidate} data-played={c.played}>
        <div>
          <small>{[c.played && "Played", c.hint && "Coach’s pick"].filter(Boolean).join(" · ") || "Alternative"}</small>
          <b>{(c.chance * 100).toFixed(2)}%</b>
        </div>
        <div>
          <MoveSequence turn={candidateTurn(turn.move_played, c)} />
          <button onClick={() => replay(candidateTurn(turn.move_played, c))}>Replay</button>
        </div>
        {i === 0 ? <small>Highest estimate among tested plays</small> :
          <small>{c.close ? "Too close to call" : "Behind the leader"} · Gap {(100 * c.loss).toFixed(2)} ± {(100 * c.margin).toFixed(2)} percentage points</small>}
      </div>
    ))}
    <details>
      <summary>How to read the estimates</summary>
      <p>The coach’s pick is the original recommendation for the full turn.
        Plays that reach the same position are combined. Each simulation looks up to {result.depth} turns ahead.</p>
      <p>Each play faces the same sample of future dice. A different sample could change the order.
        The ± number is an approximate 95% margin for the gap between two plays.
        If the gap fits inside it, the simulation can’t reliably separate them.</p>
      <p>GNU Backgammon chooses each reply and estimates the outcome at the turn limit.
        The margin covers dice sampling only. It can’t account for errors in those estimates
        or for plays outside the shortlist. {result.basis === "match" && "The cube stays at its original value."}</p>
    </details>
  </>;
}

export function RolloutButton({ review, turn, index, name, replay, autoOpen }: {
  review: Review; turn: Turn; index: number; name: string;
  replay: (move: TurnMoveResponse) => void; autoOpen: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { report, saving } = useSyncExternalStore(review.subscribe, review.read, review.read);
  const job = report?.turns.find(t => t.index === index);
  const busy = saving === index || (job && pending(job));
  useEffect(() => {
    if (autoOpen) dialog.current?.showModal();
  }, [autoOpen]);
  if (!turn.move_played.moves.length || turn.analysis_result?.choice_count === 1 || job?.state === "forced") return null;
  return <>
    <button type="button" aria-haspopup="dialog"
      onClick={() => dialog.current?.showModal()}>
      Rollout{busy ? "…" : job?.state === "done" ? " ✓" : ""}
    </button>
    <dialog className={styles.dialog} ref={dialog} aria-label="Rollout analysis">
      <header>
        <div><small>Turn {index + 1} · {name} · {turn.dice_roll.die_1}–{turn.dice_roll.die_2}</small>
          <h2>Rollout analysis</h2></div>
        <button onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <section className={styles.content}>
        <Feedback review={review} />
        {busy && <p role="status">{job?.state === "running" ? "Analyzing this turn." : "Queued for analysis."}
          {" "}You can keep playing and come back through Game history.</p>}
        {job?.state === "failed" && <p role="alert">This run didn’t finish. Your original grade is unchanged.</p>}
        {job?.result
          ? <Comparison result={job.result} turn={turn} replay={move => { dialog.current?.close(); replay(move); }} />
          : !busy && <p>Compare the played move, the original recommendation and leading alternatives using the same future dice.</p>}
        {!busy && (!job?.full || job.state === "failed") &&
          <button className="primary" disabled={saving != null} onClick={() => void review.refresh(index)}>
            {job?.state === "failed" ? "Retry rollout" : job?.result ? "Run deeper analysis" : "Run rollout"} · 1,296 trials
          </button>}
        <small>Review only. Ratings and original grades stay the same.</small>
      </section>
    </dialog>
  </>;
}
