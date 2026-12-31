"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import type { TurnMoveResponse } from "../lib/boardAdapter";
import type { PostMoveAnalysisResponse } from "../lib/gameTypes";
import { hitLesson } from "../lib/coaching";
import { cssOf, palette } from "../lib/theme";
import MoveSequence from "./MoveSequence";

type Props = {
  feedback: PostMoveAnalysisResponse | null;
  played: TurnMoveResponse;
  inPlay: boolean;
  turnPicker?: ReactNode;
  tools?: ReactNode;
  onDismiss: () => void;
  onReplay: (move: TurnMoveResponse) => void;
  onRetry?: () => void;
  onReveal?: () => void;
  arrowsVisible: boolean;
  onToggleArrows?: () => void;
};

const grades = {
  GOOD: "Good play", INACCURACY: "Slight slip", ERROR: "Error", BLUNDER: "Blunder",
};

function equity(value: number) {
  if (!Number.isFinite(value)) return "—";
  return (value > 0 ? "+" : value < 0 ? "−" : "") + Math.abs(value).toFixed(3);
}

function Play({ label, turn, chance, replay, marked, best = false }: {
  label: string;
  turn: TurnMoveResponse;
  chance?: number;
  replay: () => void;
  marked: boolean;
  best?: boolean;
}) {
  return (
    <div className="review-play" data-best={best}>
      <div className="play-label">
        {marked && <i aria-hidden style={{
          background: cssOf(best ? palette.bestMarkFill : palette.yourMarkFill),
          borderColor: cssOf(best ? palette.bestMarkEdge : palette.yourMarkEdge),
        }} />}
        {label}
        {typeof chance === "number" && <b>{(100 * chance).toFixed(1)}% win</b>}
      </div>
      <MoveSequence turn={turn} />
      <button type="button" title={best ? "Replay best move" : "Replay move"}
        aria-label={best ? "Replay best move" : "Replay move"} onClick={replay}>
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
          <path d="M6 3.8Q6 2.6 7.2 3.3L17 9.4Q18 10 17 10.6L7.2 16.7Q6 17.4 6 16.2Z" fill="currentColor" />
        </svg>
      </button>
    </div>
  );
}

export default function MoveReview({
  feedback, played, inPlay, turnPicker, tools, onDismiss, onReplay, onRetry, onReveal,
  arrowsVisible, onToggleArrows,
}: Props) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
      if (open) setOpen(false);
      else onDismiss();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, onDismiss]);

  const compare = feedback && feedback.classification !== "GOOD" && !onReveal;
  const pass = !played.moves.length;
  const grade = pass ? "No legal moves" : feedback ? grades[feedback.classification] : "Move review";
  const risk = feedback?.your_risk && feedback.best_risk
    ? hitLesson(feedback.your_risk, feedback.best_risk) : null;
  const reasons = feedback?.explanation;
  const lessons = [
    ...(reasons?.best_reasons ?? []),
    risk,
    ...(reasons?.your_drawbacks ?? []).filter(text => !risk || !text.startsWith("Your opponent can hit on")),
  ].filter((text): text is string => !!text);
  const replay = (move: TurnMoveResponse) => {
    setOpen(false);
    onReplay(move);
  };

  return (
    <section className="move-review paper" aria-label="Move review">
      <div className="review-bar">
        {turnPicker || <strong>{grade}</strong>}
        {!open && onReveal && onRetry && <button className="compact-action" onClick={onRetry}>Try again</button>}
        <button type="button" className="compact-action" aria-expanded={open} aria-controls={detailsId}
          onClick={() => setOpen(!open)}>
          {open ? "Hide details" : "Details"}
        </button>
        <button type="button" className="review-exit" onClick={onDismiss}>
          {inPlay ? "Back to play" : "Results"}
        </button>
      </div>
      <div id={detailsId} data-open={open} className="review-content">
        {turnPicker && <h2 data-grade={feedback?.classification}>{grade}</h2>}
        {onReveal ? (
          <>
            <p>Can you find a stronger play? Your original move stays in the match.</p>
            <div className="review-actions">
              {onRetry && <button className="primary" onClick={onRetry}>Try again</button>}
              <button onClick={onReveal}>Show answer</button>
            </div>
          </>
        ) : (
          <>
            {compare && lessons.length > 0 && <p>{lessons[0]}</p>}
            {!pass && (
              <div className="play-comparison">
                <Play label={turnPicker ? "Played" : "Your move"} turn={played}
                  chance={feedback?.your_win_probability} marked={!!onToggleArrows && arrowsVisible}
                  replay={() => replay(played)} />
                {compare && feedback && (
                  <Play label="Best move" turn={feedback.best_move} best
                    chance={feedback.best_win_probability} marked={!!onToggleArrows && arrowsVisible}
                    replay={() => replay(feedback.best_move)} />
                )}
              </div>
            )}
            {(onToggleArrows || (compare && onRetry)) && (
              <div className="review-actions">
                {compare && onRetry && <button onClick={onRetry}>Try again</button>}
                {onToggleArrows && (
                  <button type="button" onClick={onToggleArrows}>
                    {arrowsVisible ? "Hide markers" : "Show markers"}
                  </button>
                )}
              </div>
            )}
            {feedback && !pass && (
              <details className="coach-details">
                <summary>Analysis details</summary>
                <dl>
                  <div><dt>Played equity</dt><dd>{equity(feedback.your_equity)}</dd></div>
                  <div><dt>Best equity</dt><dd>{equity(feedback.best_equity)}</dd></div>
                  <div><dt>Equity lost</dt><dd>{Math.abs(feedback.equity_loss).toFixed(3)}</dd></div>
                </dl>
                {compare && lessons.slice(1).map((text, i) => <p key={i}>{text}</p>)}
                {onToggleArrows && <p>Dots mark starting and landing points. Two dots mean both plays use that point.</p>}
                {(feedback.ranking_method?.includes("fallback") || feedback.ranking_method?.startsWith("Offline")) &&
                  <p>Estimated with the basic evaluator.</p>}
                {feedback.opening_book_applied && <p>The opening book guided this recommendation.</p>}
                {feedback.rollout_used && <p>Rollout used{feedback.rollout_candidates_scored > 0 &&
                  ` · ${feedback.rollout_candidates_scored} plays`}.</p>}
              </details>
            )}
            {tools && <div className="review-tools">{tools}</div>}
          </>
        )}
      </div>
    </section>
  );
}
