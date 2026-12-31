"use client";

import { useEffect, useState, type ReactNode } from "react";
import TableIllustration from "./TableIllustration";
import FriendsPanel, { turnLabel } from "./FriendsPanel";
import styles from "./FriendsPanel.module.css";
import type { Social, User } from "../lib/useSocial";
import type { ComputerDifficulty } from "../lib/difficulty";

type GameStats = {
  vsComputer: { wins: number; losses: number };
  online: { wins: number; losses: number };
  local: { games: number };
};

type Props = {
  history: ReactNode;
  social: Social;
  challenged: User | null;
  onInvite: (friend: User) => void;
  onAcceptInvite: (code: string) => void;
  isBusy: boolean;
  error: string | null;
  clearError: () => void;
  waitingCode: string | null;
  onCancel: () => void;
  onResume?: () => void;
  onResumeOffline?: () => void;
  disconnected: boolean;
  offlineReady: boolean;
  matchLength: 1 | 3 | 5 | 7 | 9;
  setMatchLength: (n: 1 | 3 | 5 | 7 | 9) => void;
  computerDifficulty: ComputerDifficulty;
  setComputerDifficulty: (d: ComputerDifficulty) => void;
  joinCodeInput: string;
  setJoinCodeInput: (s: string) => void;
  onPlayComputer: (offline: boolean) => void;
  onLearn: () => void;
  onDaily: () => void;
  onPlayLocal: (offline: boolean) => void;
  onCreateOnline: () => void;
  onJoinOnline: () => void;
  stats?: GameStats;
  onResetStats?: () => void;
};

export default function StartGameOverlay({
  history,
  social,
  challenged,
  onInvite,
  onAcceptInvite,
  isBusy,
  error,
  clearError,
  waitingCode,
  onCancel,
  onResume,
  onResumeOffline,
  disconnected,
  offlineReady,
  matchLength,
  setMatchLength,
  computerDifficulty,
  setComputerDifficulty,
  joinCodeInput,
  setJoinCodeInput,
  onPlayComputer,
  onLearn,
  onDaily,
  onPlayLocal,
  onCreateOnline,
  onJoinOnline,
  stats,
  onResetStats,
}: Props) {
  const [mode, setMode] = useState("Computer");
  const [showFriends, setShowFriends] = useState(false);
  const [preferOffline, setPreferOffline] = useState(false);
  const offline = disconnected || preferOffline;
  useEffect(() => {
    if (disconnected) {
      setShowFriends(false);
      setMode(previous => previous === "Online" ? "Local" : previous);
    }
  }, [disconnected]);
  const [copied, setCopied] = useState(false);
  const invite = social.invites[0];
  const ready = social.matches.filter((match) => match.your_turn);
  const next = ready[0];
  const requests = social.incoming.length;
  const switchView = () => {
    setShowFriends(!showFriends);
    clearError();
    social.clearError();
    window.scrollTo(0, 0);
  };
  const code = joinCodeInput.trim();
  const labels = {
    BEGINNER: "Chooses randomly from the five best plays.",
    INTERMEDIATE: "Chooses from the top three plays (50%, 30%, 20%).",
    ADVANCED: "Picks the best play 80% of the time, second best 20%.",
    EXPERT: "Always chooses the highest-ranked play.",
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
        {waitingCode && challenged ? (
          <>
            <span className="eyebrow">Rated match · First to {matchLength}</span>
            <h1>Challenge sent</h1>
            <p role="status">
              Waiting for <strong>@{challenged.username}</strong> to join. Keep this tab open.
              The invite expires after five minutes.
            </p>
            <button disabled={isBusy} onClick={onCancel}>Cancel challenge</button>
          </>
        ) : waitingCode ? (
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
        ) : showFriends ? (
          <>
            <div className="setup-title">
              <h1>Friends</h1>
              <button disabled={isBusy || social.busy} onClick={switchView}>← New game</button>
            </div>
            <FriendsPanel
              social={social}
              isBusy={isBusy}
              matchLength={matchLength}
              setMatchLength={setMatchLength}
              onInvite={onInvite}
              onJoin={onAcceptInvite}
            />
          </>
        ) : (
          <>
            <div className="setup-title">
              <h1>New game</h1>
              <small className="offline-ready" role="status">
                {disconnected ? "You’re offline" : offlineReady ? "✓ Available offline" : null}
              </small>
            </div>
            {!disconnected && invite && (
              <div className="challenge-notice" role="status">
                <p><strong>@{invite.host.username}</strong> challenged you to a match.
                  {" "}First to {invite.match_length} · {invite.by_turn ? "Play by turns" : "Live"}</p>
                <button disabled={isBusy} onClick={() => onAcceptInvite(invite.lobby_code)}>Join</button>
                <button disabled={isBusy} onClick={switchView}>Invites</button>
              </div>
            )}
            {!disconnected && next && (
              <div className="challenge-notice" role="status">
                <p><strong>{turnLabel(next)}</strong> against @{next.opponent} · {next.score}–{next.opponent_score}</p>
                <button className="primary" disabled={isBusy} onClick={() => onAcceptInvite(next.lobby_code)}>Play turn</button>
                <button disabled={isBusy} onClick={switchView}>Matches ({social.matches.length})</button>
              </div>
            )}
            {onResumeOffline && (
              <button disabled={isBusy} onClick={onResumeOffline}>
                Resume offline match
              </button>
            )}
            {onResume && (
              <button disabled={isBusy || social.loading || disconnected} onClick={onResume}>
                {disconnected ? "Reconnect to resume server match" : onResumeOffline ? "Resume server match" : "Resume match"}
              </button>
            )}
            <div className="modes" role="group" aria-label="Play mode">
              {["Computer", "Local", "Online"].map((name, i) => (
                <button
                  key={name}
                  aria-pressed={mode === name}
                  disabled={isBusy || (name === "Online" && disconnected)}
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
                  : social.user
                    ? "Share a code or join a lobby. Matches are rated when both players sign in."
                    : "Play as a guest with a code, or sign in under Friends for rated matches."}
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
            {mode !== "Online" && (
              <label className="offline-choice">
                <input type="checkbox" checked={offline} disabled={disconnected || isBusy}
                  onChange={(event) => { setPreferOffline(event.target.checked); clearError(); }} />
                <span>Play offline
                  {offline && <small>{mode === "Computer"
                    ? "Basic opponent and hints · Saved on this device" : "Pass and play · Saved on this device"}</small>}
                </span>
              </label>
            )}
            <button
              className="primary"
              disabled={isBusy || (mode === "Online" && (social.loading || disconnected))}
              onClick={
                mode === "Computer"
                  ? () => onPlayComputer(offline)
                  : mode === "Local"
                    ? () => onPlayLocal(offline)
                    : () => onCreateOnline()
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
                  if (!isBusy && !social.loading && code.length === 6) onJoinOnline();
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
                <button disabled={isBusy || social.loading || code.length !== 6}>Join</button>
              </form>
            )}
            <div className={styles.shortcuts}>
              <div className={styles.learn} role="group" aria-label="Learn backgammon">
                <button disabled={isBusy} onClick={onLearn}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden>
                    <path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/>
                  </svg>
                  Learn &amp; practice
                </button>
                <button disabled={isBusy} onClick={onDaily}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <rect x="3" y="5" width="18" height="16" rx="3"/>
                    <path d="M3 10h18M8 3v4m8-4v4m-7 8 2 2 4-4"/>
                  </svg>
                  Daily puzzle
                </button>
              </div>
              {history}
              <button className="friends-link" onClick={switchView} disabled={isBusy || disconnected}>
                <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="1.7" strokeLinecap="round" aria-hidden>
                  <circle cx="9" cy="7" r="4" />
                  <path d="M2 21v-2a7 6 0 0 1 14 0v2M16 3a4 4 0 0 1 0 8M18 14q4 1 4 6v1" />
                </svg>
                <span>
                  Friends &amp; ratings
                  <small>{disconnected ? "Connect to the internet to play friends" : social.user ? `@${social.user.username} · ${social.user.rating} Elo`
                    : social.loading ? "Checking account…" : "Sign in or create an account"}</small>
                  {!!social.matches.length && <small>{social.matches.length} in progress · {ready.length} to play</small>}
                </span>
                {requests > 0 && <b aria-label={`${requests} friend requests`}>{requests}</b>}
                <span aria-hidden>›</span>
              </button>
            </div>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {!showFriends && !waitingCode && stats && !!gamesPlayed && (
          <details className="record">
            <summary>Device record · {gamesPlayed} played</summary>
            <p>
              Computer · {stats.vsComputer.wins}W / {stats.vsComputer.losses}L<br />
              Online · {stats.online.wins}W / {stats.online.losses}L<br />
              Local · {stats.local.games} played
            </p>
            <button disabled={isBusy} onClick={onResetStats}>
              Reset device record
            </button>
          </details>
        )}
      </section>
    </div>
  );
}
