"use client";

import { useState, type ReactNode, type CSSProperties } from "react";
import type { PlayerPerf } from "../lib/perfRating";
import { tierClass } from "../lib/perfRating";
import type { DiceStatus } from "../lib/useDiceReport";

type PlayerColor = "WHITE" | "BLACK";

type Props = {
  onProgress: () => void;
  onPractice?: () => void;
  recap?: ReactNode;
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

  // Loser pip count gives a rough sense of gammon / backgammon.
  const loserPip = winner === "WHITE" ? pipBlack : pipWhite;

  let headline: string;
  if (youWon) headline = matchOver ? "Match Won" : "Game Won";
  else if (youLost) headline = matchOver ? "Match Lost" : "Game Lost";
  else headline = `${winner} Wins`;

  const headlineClass = youWon
    ? "game-over-headline-win"
    : youLost
      ? "game-over-headline-loss"
      : "game-over-headline-neutral";

  // Perf columns: order so the local player is on the left.
  const myColor: PlayerColor = localPlayerColor ?? "WHITE";
  const oppColor: PlayerColor = myColor === "WHITE" ? "BLACK" : "WHITE";
  const myPerf = myColor === "WHITE" ? perfWhite : perfBlack;
  const oppPerf = oppColor === "WHITE" ? perfWhite : perfBlack;
  const myName = difficulty ? "You" : localPlayerColor ? `You (${myColor})` : "White";
  const oppName = difficulty ? "Computer" : localPlayerColor ? `${opponentName ?? "Opponent"} (${oppColor})` : "Black";

  const [showHelp, setShowHelp] = useState(false);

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
    <div className="game-over-banner" role="status" aria-live="polite">
      {!youLost && <div className="victory" aria-hidden>
        {Array.from({ length: 48 }, (_, n) =>
          <i key={n} style={{
            left: ((n * 37) % 100) + "%", animationDelay: (n % 11) * 0.065 + "s",
            "--drift": (n % 2 ? 1 : -1) * (24 + n % 7 * 16) + "px",
          } as CSSProperties} />)}
      </div>}
      <div className={`game-over-card ${headlineClass}`}>
        <div className="game-over-headline">
          {headline}
          {ratingResult && (
            <div className="elo-result">
              {([myColor, oppColor] as const).map((color) => {
                const { before, after } = ratingResult[color];
                const delta = after - before;
                return (
                  <div key={color}>
                    {color === myColor ? "You" : opponentName} · {before} → <strong>{after} Elo</strong>
                    {" "}({delta > 0 ? "+" : ""}{delta})
                  </div>
                );
              })}
            </div>
          )}
          {resignation && <div className="game-over-resignation">{resignation}</div>}
        </div>
        <div className="game-over-stats">
          <div className="game-over-stat">
            <span className="game-over-stat-lbl">Match</span>
            <span className="game-over-stat-val">
              {scoreWhite} – {scoreBlack} / {matchLength}
            </span>
          </div>
          <div className="game-over-stat">
            <span className="game-over-stat-lbl">Loser pips left</span>
            <span className="game-over-stat-val">{loserPip}</span>
          </div>
        </div>

        <div className="game-over-luck">
          {recap}
          {cubeReview}
          {luck}
        </div>
        <div className="perf-section">
          <div className="perf-section-head">
            <span className="perf-section-title">Level of play</span>
            <small>Lower PR is better</small>
            <button
              type="button"
              className="perf-help-btn"
              aria-label="How is this calculated?"
              aria-expanded={showHelp}
              title="How is this calculated?"
              onClick={() => setShowHelp((v) => !v)}
            >
              ?
            </button>
          </div>
          {showHelp ? (
            <div className="perf-help">
              Performance rating (PR) is 1,000 times the average equity lost per analyzed turn.
              For example, 0.20 lost over 20 turns gives 10 PR (Advanced).
              Each level uses the unrounded PR for this match.
              {matchLength > 1 && " Cube decisions are reviewed separately from checker PR."}
              <br />
              Up to 5 is World Class, then up to 8 Expert, up to 12 Advanced,
              up to 18 Intermediate and up to 25 Casual. Above 25 is Beginner.
              {difficulty && (
                <>
                  <br />
                  You chose {difficulty[0] + difficulty.slice(1).toLowerCase()} difficulty.
                  Both ratings reflect the moves each side played, so the computer can earn a different level.
                </>
              )}
            </div>
          ) : null}
          <table className="perf-table" aria-label="Level of play">
            <thead>
              <tr>
                <th scope="col">Player</th>
                <th scope="col">{myName}</th>
                <th scope="col">{oppName}</th>
              </tr>
            </thead>
            <tbody>
              {perfRow("PR", (perf) => <strong className="perf-pr-num">{perf.pr.toFixed(1)}</strong>)}
              {perfRow("Level", (perf) => (
                <span className={`perf-tier ${tierClass(perf.tier)}`}>{perf.tier}</span>
              ), "Unrated")}
            </tbody>
            <tbody>
              {perfRow("Turns rated", (perf) => perf.movesAnalyzed, 0)}
              {perfRow("Equity lost", (perf) => perf.totalEquityLoss.toFixed(2))}
            </tbody>
            <tbody>
              {perfRow("Slips", (perf) => perf.small)}
              {perfRow("Errors", (perf) => perf.medium)}
              {perfRow("Blunders", (perf) => perf.blunders)}
            </tbody>
          </table>
          {ratingNote && <small>{ratingNote}</small>}
        </div>

        <button className="results-dice" data-status={diceStatus} onClick={onDiceReport}>
          <span>Dice report</span>
          <strong>{{
            verified: "✓ Rolls verified",
            failed: "Verification failed",
            checking: "Checking rolls…",
            unavailable: "Verification unavailable",
            offline: "Rolled on this device",
            pending: "Check rolls",
          }[diceStatus]} ›</strong>
        </button>
        <div className="results-extras">
          {rematch}
          {onPractice && <button onClick={onPractice}>Retry biggest mistake</button>}
          {localPlayerColor && <button onClick={onProgress}>My progress</button>}
        </div>
        <div className="game-over-actions">
          {onReview && (
            <button type="button" onClick={onReview}>
              {mistakeCount ? `Review mistakes (${mistakeCount})` : "Review game"}
            </button>
          )}
          <button type="button" className="game-over-continue" onClick={onContinue}>
            {matchOver ? "Back to lobby" : "Continue"}
          </button>
        </div>
      </div>
    </div>
  );
}
