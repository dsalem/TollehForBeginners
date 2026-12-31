"use client";

import { useEffect, useRef, type ReactNode, type CSSProperties } from "react";
import type { PlayerPerf } from "../lib/perfRating";
import type { DiceStatus } from "../lib/useDiceReport";

type PlayerColor = "WHITE" | "BLACK";

type Props = {
  onProgress: () => void;
  onPractice?: () => void;
  recap?: ReactNode;
  archived: boolean;
  saveStatus: "saving" | "saved" | "failed";
  rollout?: ReactNode;
  rematch?: ReactNode;
  winner: PlayerColor;
  opponentName?: string;
  ratingResult?: Record<PlayerColor, { before: number; after: number }> | null;
  resignation?: string;
  localPlayerColor: PlayerColor | null;
  scoreWhite: number;
  scoreBlack: number;
  matchLength: number;
  pipWhite: number;
  pipBlack: number;
  perfWhite: PlayerPerf;
  perfBlack: PlayerPerf;
  ratingNote?: ReactNode;
  onReview?: () => void;
  onDiceReport: () => void;
  diceStatus: DiceStatus;
  mistakeCount: number;
  onContinue: () => void;
  luck: ReactNode;
  cubeReview?: ReactNode;
  difficulty?: string | null;
};

export default function GameOverBanner({
  onProgress,
  onPractice,
  recap,
  archived,
  saveStatus,
  rollout,
  rematch,
  winner,
  opponentName,
  ratingResult,
  resignation,
  localPlayerColor,
  scoreWhite,
  scoreBlack,
  matchLength,
  pipWhite,
  pipBlack,
  perfWhite,
  perfBlack,
  ratingNote,
  onReview,
  onDiceReport,
  diceStatus,
  mistakeCount,
  onContinue,
  luck,
  cubeReview,
  difficulty,
}: Props) {
  const youWon = localPlayerColor !== null && winner === localPlayerColor;
  const youLost = localPlayerColor !== null && winner !== localPlayerColor;

  // Single-game vs match-completion. The backend marks `winner` when the
  // match ends, so reaching matchLength means the whole match is over.
  const winnerScore = winner === "WHITE" ? scoreWhite : scoreBlack;
  const matchOver = winnerScore >= matchLength;

  const loserPip = winner === "WHITE" ? pipBlack : pipWhite;
  const result = matchOver ? "Match" : "Game";
  const headline = youWon ? result + " won" : youLost ? result + " lost"
    : winner === "WHITE" ? "White wins" : "Black wins";
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  // Perf columns: order so the local player is on the left.
  const myColor: PlayerColor = localPlayerColor ?? "WHITE";
  const oppColor: PlayerColor = myColor === "WHITE" ? "BLACK" : "WHITE";
  const myPerf = myColor === "WHITE" ? perfWhite : perfBlack;
  const oppPerf = oppColor === "WHITE" ? perfWhite : perfBlack;
  const myName = localPlayerColor ? "You" : "White";
  const oppName = difficulty ? "Computer" : localPlayerColor ? opponentName ?? "Opponent" : "Black";
  const score = { WHITE: scoreWhite, BLACK: scoreBlack };
  const perfRow = (
    label: string,
    value: (perf: PlayerPerf) => ReactNode,
    unrated: ReactNode = "—",
  ) => (
    <tr>
      <th scope="row">{label}</th>
      <td>{myPerf.movesAnalyzed ? value(myPerf) : unrated}</td>
      <td>{oppPerf.movesAnalyzed ? value(oppPerf) : unrated}</td>
    </tr>
  );

  return (
    <dialog className="game-over-banner" ref={dialog} aria-labelledby="result-title"
      onCancel={event => event.preventDefault()}>
      {!archived && !youLost && <div className="victory" aria-hidden>
        {Array.from({ length: 48 }, (_, n) =>
          <i key={n} style={{
            left: ((n * 37) % 100) + "%", animationDelay: (n % 11) * 0.065 + "s",
            "--drift": (n % 2 ? 1 : -1) * (24 + n % 7 * 16) + "px",
          } as CSSProperties} />)}
      </div>}
      <div className="game-over-card">
        <header>
          <h2 id="result-title">{headline}</h2>
          <small>First to {matchLength}</small>
        </header>
        <table className="perf-table" aria-label="Score and level of play">
          <thead>
            <tr><th scope="col">Player</th><th scope="col">{myName}</th><th scope="col">{oppName}</th></tr>
          </thead>
          <tbody>
            <tr className="result-score">
              <th scope="row">Score</th>
              <td>{score[myColor]}</td>
              <td>{score[oppColor]}</td>
            </tr>
            {ratingResult && (
              <tr>
                <th scope="row">Elo</th>
                {[myColor, oppColor].map(color => {
                  const { before, after } = ratingResult[color];
                  const delta = after - before;
                  return <td key={color} title={`Previously ${before}`}>{after} ({delta > 0 ? "+" : ""}{delta})</td>;
                })}
              </tr>
            )}
            {perfRow("Rating (PR)", perf => perf.pr.toFixed(1))}
            {perfRow("Level", perf => perf.tier, "Unrated")}
          </tbody>
        </table>
        {resignation && <p>{resignation}</p>}
        {ratingNote && <small>{ratingNote}</small>}
        {rematch}
        <div className="result-reports">
          <details>
            <summary>Performance details</summary>
            <table className="perf-table" aria-label="Checker performance">
              <thead>
                <tr><th scope="col">Player</th><th scope="col">{myName}</th><th scope="col">{oppName}</th></tr>
              </thead>
              <tbody>
                {perfRow("Turns rated", perf => perf.movesAnalyzed, 0)}
                {perfRow("Equity lost", perf => perf.totalEquityLoss.toFixed(2))}
                {perfRow("Slips", perf => perf.small)}
                {perfRow("Errors", perf => perf.medium)}
                {perfRow("Blunders", perf => perf.blunders)}
              </tbody>
            </table>
            <p>The losing side had {loserPip} pips left.</p>
            <p>Lower PR is better. Performance rating is 1,000 times the average equity lost per rated turn.
              {matchLength > 1 && " Cube decisions are graded separately."}</p>
            <p>Up to 5 is World Class, up to 8 Expert, up to 12 Advanced, up to 18 Intermediate
              and up to 25 Casual. Above 25 is Beginner. Levels use the unrounded rating.</p>
            {difficulty && <p>You chose {difficulty[0] + difficulty.slice(1).toLowerCase()} difficulty.
              The computer’s level here reflects the moves it actually played.</p>}
          </details>
          {luck && (
            <details>
              <summary>Dice luck and win chance</summary>
              {luck}
            </details>
          )}
          {rollout}
          {cubeReview}
          {recap}
          <button className="results-dice" data-status={diceStatus} onClick={onDiceReport}>
            Dice report
            <small>{{
              verified: "Rolls verified",
              failed: "Verification failed",
              checking: "Checking rolls…",
              unavailable: "Verification unavailable",
              offline: "Rolled on this device",
              pending: "Check rolls",
            }[diceStatus]}</small>
          </button>
        </div>
        {(onPractice || localPlayerColor) && (
          <div className="results-extras">
            {onPractice && <button onClick={onPractice}>Retry biggest mistake</button>}
            {localPlayerColor && <button onClick={onProgress}>My progress</button>}
          </div>
        )}
        {saveStatus === "failed"
          ? <p role="alert">Couldn’t save this match. Check browser storage before leaving.</p>
          : !archived && <small role="status">{saveStatus === "saving" ? "Saving match…" : "Saved in Game history on this device"}</small>}
      </div>
      <div className="game-over-actions">
        {onReview && (
          <button type="button" className="primary" onClick={onReview}>
            {mistakeCount ? `Review mistakes (${mistakeCount})` : "Review game"}
          </button>
        )}
        <button type="button" onClick={onContinue}>{matchOver ? "Back to lobby" : "Continue"}</button>
      </div>
    </dialog>
  );
}
