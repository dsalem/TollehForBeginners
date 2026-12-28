"use client";

import { useState } from "react";
import TableIllustration from "./TableIllustration";

type ComputerDifficulty = "BEGINNER" | "INTERMEDIATE" | "ADVANCED" | "EXPERT";

type GameStats = {
  vsComputer: { wins: number; losses: number };
  online: { wins: number; losses: number };
  local: { games: number };
};

type Props = {
  isBusy: boolean;
  error: string | null;
  clearError: () => void;
  waitingCode: string | null;
  onCancel: () => void;
  onResume?: () => void;
  matchLength: 1 | 3 | 5 | 7 | 9;
  setMatchLength: (n: 1 | 3 | 5 | 7 | 9) => void;
  computerDifficulty: ComputerDifficulty;
  setComputerDifficulty: (d: ComputerDifficulty) => void;
  joinCodeInput: string;
  setJoinCodeInput: (s: string) => void;
  onPlayComputer: () => void;
  onPlayLocal: () => void;
  onCreateOnline: () => void;
  onJoinOnline: () => void;
  stats?: GameStats;
  onResetStats?: () => void;
};

export default function StartGameOverlay({
  isBusy,
  error,
  clearError,
  waitingCode,
  onCancel,
  onResume,
  matchLength,
  setMatchLength,
  computerDifficulty,
  setComputerDifficulty,
  joinCodeInput,
  setJoinCodeInput,
  onPlayComputer,
  onPlayLocal,
  onCreateOnline,
  onJoinOnline,
  stats,
  onResetStats,
}: Props) {
  const [mode, setMode] = useState("Computer");
  const [copied, setCopied] = useState(false);
  const code = joinCodeInput.trim();
  const labels = {
    BEGINNER: "Picks at random from the five best plays, with equal chances.",
    INTERMEDIATE: "Favors the best of the top three plays (50%, 30%, 20%).",
    ADVANCED: "Picks the best play 80% of the time and the second best 20%.",
    EXPERT: "Always picks the engine’s highest-ranked play.",
  };
  const gamesPlayed =
    stats &&
    stats.local.games +
      stats.vsComputer.wins +
      stats.vsComputer.losses +
      stats.online.wins +
      stats.online.losses;
  return (
    <div className="welcome">
      <TableIllustration />
      <section className="setup paper">
        {waitingCode ? (
          <>
            <span className="eyebrow">Online match</span>
            <h1>Invite a friend</h1>
            <p>Share this code. Your match starts when they join.</p>
            <strong className="lobby-code">{waitingCode}</strong>
            <button
              className="primary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(waitingCode);
                  setCopied(true);
                } catch {
                  window.prompt("Copy your game code", waitingCode);
                }
              }}
            >
              {copied ? "Code copied" : "Copy code"}
            </button>
            <button
              onClick={() => {
                onCancel();
                setCopied(false);
              }}
            >
              Stop waiting
            </button>
          </>
        ) : (
          <>
            <h1>New game</h1>
            {onResume && (
              <button disabled={isBusy} onClick={onResume}>
                Resume match
              </button>
            )}
            <div className="modes" role="group" aria-label="Play mode">
              {["Computer", "Local", "Online"].map((name, i) => (
                <button
                  key={name}
                  aria-pressed={mode === name}
                  disabled={isBusy}
                  onClick={() => {
                    setMode(name);
                    clearError();
                  }}
                >
                  <svg
                    width="21"
                    height="21"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    aria-hidden
                  >
                    <path
                      d={
                        [
                          "M3 4h18v13H3zM12 17v4M8 21h8",
                          "M10 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM1 20v-2a6 5 0 0 1 12 0v2M15 6a3 3 0 0 1 0 6M16 13q6 0 6 7",
                          "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2q-9 10 0 20 9-10 0-20Z",
                        ][i]
                      }
                    />
                  </svg>
                  {name}
                </button>
              ))}
            </div>
            {mode === "Computer" ? (
              <label className="level">
                Opponent level
                <select
                  value={computerDifficulty}
                  disabled={isBusy}
                  onChange={(e) => setComputerDifficulty(e.target.value as ComputerDifficulty)}
                >
                  {Object.keys(labels).map((k) => (
                    <option key={k} value={k}>
                      {k[0] + k.slice(1).toLowerCase()}
                    </option>
                  ))}
                </select>
                <small>{labels[computerDifficulty]}</small>
              </label>
            ) : (
              <p>
                {mode === "Local"
                  ? "Take turns on this device. White moves toward point 1 and Black toward point 24."
                  : "Create a match, or enter a friend’s code below to join theirs."}
              </p>
            )}
            <fieldset disabled={isBusy}>
              <legend>
                Match length{" "}
                <span>
                  First to {matchLength} {matchLength === 1 ? "point" : "points"}
                </span>
              </legend>
              <div className="lengths">
                {([1, 3, 5, 7, 9] as const).map((n) => (
                  <button
                    key={n}
                    aria-pressed={matchLength === n}
                    onClick={() => setMatchLength(n)}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </fieldset>
            <button
              className="primary"
              disabled={isBusy}
              onClick={
                mode === "Computer"
                  ? onPlayComputer
                  : mode === "Local"
                    ? onPlayLocal
                    : onCreateOnline
              }
            >
              {isBusy
                ? "Connecting…"
                : mode === "Online"
                  ? "Create lobby"
                  : mode === "Local"
                    ? "Play on this device"
                    : "Play vs computer"}
              <span aria-hidden>→</span>
            </button>
            {mode === "Online" && (
              <form
                className="join"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!isBusy && code.length === 6) onJoinOnline();
                }}
              >
                <input
                  aria-label="Join code"
                  placeholder="6-character code"
                  value={joinCodeInput}
                  autoComplete="off"
                  onChange={(e) =>
                    setJoinCodeInput(
                      e.target.value
                        .toUpperCase()
                        .replace(/[^A-Z0-9]/g, "")
                        .slice(0, 6),
                    )
                  }
                  disabled={isBusy}
                />
                <button disabled={isBusy || code.length !== 6}>Join</button>
              </form>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {stats && !!gamesPlayed && (
          <details className="record">
            <summary>Your record · {gamesPlayed} played</summary>
            <p>
              Computer · {stats.vsComputer.wins}W / {stats.vsComputer.losses}L<br />
              Online · {stats.online.wins}W / {stats.online.losses}L<br />
              Local · {stats.local.games} played
            </p>
            <button disabled={isBusy} onClick={onResetStats}>
              Reset record
            </button>
          </details>
        )}
      </section>
    </div>
  );
}
