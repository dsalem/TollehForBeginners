"use client";

import { useState } from "react";
import type { FriendMatch, Social, User } from "../lib/useSocial";
import styles from "./FriendsPanel.module.css";

type MatchLength = 1 | 3 | 5 | 7 | 9;
type Props = {
  social: Social;
  isBusy: boolean;
  matchLength: MatchLength;
  setMatchLength: (length: MatchLength) => void;
  onInvite: (friend: User) => void;
  onJoin: (code: string) => void;
};

const usernameProps = {
  required: true,
  autoCapitalize: "none",
  autoCorrect: "off",
  spellCheck: false,
  pattern: "[a-zA-Z0-9_]{3,20}",
  title: "Use 3–20 letters (A–Z), digits or underscores.",
};

function AccountForm({ social, disabled }: { social: Social; disabled: boolean }) {
  const [register, setRegister] = useState(false);
  return (
    <form
      className={styles.panel}
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void social.signIn(register, String(data.get("username")), String(data.get("password")));
      }}
    >
      <p>Challenge friends, track your score against each player and build your Elo rating.</p>
      <label className="level">
        Username
        <input {...usernameProps} name="username" autoComplete="username" disabled={disabled} />
        {register && <small>{usernameProps.title}</small>}
      </label>
      <label className="level">
        Password
        <input
          key={String(register)}
          type="password"
          name="password"
          autoComplete={register ? "new-password" : "current-password"}
          required
          minLength={8}
          maxLength={128}
          disabled={disabled}
        />
        {register && <small>Use 8–128 characters. Save your password, as there’s no reset option.</small>}
      </label>
      {social.error && <p role="alert">{social.error}</p>}
      <button className="primary" disabled={disabled}>
        {social.busy ? "Connecting…" : register ? "Create account" : "Sign in"}
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          social.clearError();
          setRegister(!register);
        }}
      >
        {register ? "Already have an account? Sign in" : "Create account"}
      </button>
    </form>
  );
}

function Player({ user, note }: { user: User; note?: string }) {
  return (
    <div className={styles.player}>
      <strong>{user.username}</strong> <span>{user.rating} Elo</span>
      {note && <small>{note}</small>}
    </div>
  );
}

function score(record?: Social["opponents"][number]) {
  if (!record) return "No matches yet";
  return `${record.wins}W / ${record.losses}L · ${record.points_for}–${record.points_against} points`;
}

export function turnLabel(match: FriendMatch) {
  if (match.action === "finished") return match.score > match.opponent_score ? "Won" : "Lost";
  if (!match.your_turn) return "Their turn";
  if (match.action === "double") return "Respond to double";
  if (match.action === "resignation") return "Respond to resignation";
  return "Your turn";
}

export default function FriendsPanel({
  social, isBusy, matchLength, setMatchLength, onInvite, onJoin,
}: Props) {
  const { user, invites, incoming, outgoing, friends, opponents, matches, recent, sent } = social;
  const [byTurn, setByTurn] = useState(false);
  const [notice, setNotice] = useState("");
  const disabled = isBusy || social.busy;
  if (!user) {
    if (social.loading) return <p role="status">Checking your account…</p>;
    return <AccountForm social={social} disabled={disabled} />;
  }

  const records = new Map(opponents.map((record) => [record.user.id, record]));
  const status = new Map<string, string>();
  for (const friend of friends) status.set(friend.id, "Friend");
  for (const request of outgoing) status.set(request.id, "Sent");
  for (const request of incoming) status.set(request.id, "Pending");

  const renderMatch = (match: FriendMatch) => (
    <div key={match.game_id} className={styles.row}>
      <div className={styles.player}>
        <strong>@{match.opponent}</strong> <span>{turnLabel(match)}</span>
        <small>{match.score}–{match.opponent_score} · First to {match.match_length}</small>
      </div>
      <button
        className={match.your_turn ? "primary" : undefined}
        disabled={disabled}
        onClick={() => onJoin(match.lobby_code)}
      >{match.action === "finished" ? "Results" : match.your_turn ? "Play" : "View"}</button>
    </div>
  );

  return (
    <div className={styles.panel}>
      <div className={styles.profile}>
        <div className={styles.row}>
          <Player user={user} />
          <button onClick={social.signOut} disabled={disabled}>Sign out</button>
        </div>
        <details>
          <summary>How ratings work</summary>
          <p>
            Everyone starts at 1200 Elo. Only completed online matches between two signed-in
            players count. You gain more for beating a higher-rated opponent.
          </p>
        </details>
      </div>
      {social.error && <p role="alert">{social.error}</p>}
      {matches.length > 0 && (
        <section>
          <h2>In progress</h2>
          <small>Sign in on any device. Play within 7 days of the last move.</small>
          {[...matches].sort((a, b) => Number(b.your_turn) - Number(a.your_turn)).map(renderMatch)}
        </section>
      )}
      {invites.length > 0 && (
        <section aria-label="Match invites" aria-live="polite">
          <h2>Match invites</h2>
          {invites.map(({ lobby_code, host, match_length, by_turn }) => (
            <div key={lobby_code} className={styles.row}>
              <Player user={host} note={`First to ${match_length} · ${by_turn ? "Play by turns" : "Live"}`} />
              <button
                className="primary"
                disabled={disabled}
                aria-label={`Join ${host.username}’s match`}
                onClick={() => onJoin(lobby_code)}
              >Join</button>
              <button
                disabled={disabled}
                aria-label={`Decline ${host.username}’s invite`}
                onClick={() => social.decline(lobby_code)}
              >Decline</button>
            </div>
          ))}
        </section>
      )}
      {sent.length > 0 && (
        <section>
          <h2>Waiting for a reply</h2>
          {sent.map(({ friend, lobby_code, match_length, by_turn }) => (
            <div key={lobby_code} className={styles.row}>
              <Player user={friend} note={`First to ${match_length} · ${by_turn ? "Play by turns" : "Live"}`} />
              <button disabled={disabled} onClick={() => {
                setNotice("");
                void social.decline(lobby_code);
              }}>Cancel invite</button>
            </div>
          ))}
        </section>
      )}
      <section>
        <form
          className={styles.add}
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const name = String(new FormData(form).get("friend"));
            if (await social.request(name)) form.reset();
          }}
        >
          <input
            {...usernameProps}
            aria-label="Friend’s username"
            name="friend"
            placeholder="Friend’s username"
            autoComplete="off"
            disabled={disabled}
          />
          <button disabled={disabled}>Add friend</button>
        </form>
        {incoming.map((player) => (
          <div key={player.id} className={styles.row}>
            <Player user={player} note="Friend request" />
            <button
              className="primary"
              disabled={disabled}
              aria-label={`Accept ${player.username}’s request`}
              onClick={() => social.accept(player.id)}
            >Accept</button>
            <button
              disabled={disabled}
              aria-label={`Decline ${player.username}’s request`}
              onClick={() => social.remove(player.id)}
            >Decline</button>
          </div>
        ))}
        {outgoing.map((player) => (
          <div key={player.id} className={styles.row}>
            <Player user={player} note="Request sent" />
            <button
              disabled={disabled}
              aria-label={`Cancel request to ${player.username}`}
              onClick={() => social.remove(player.id)}
            >Cancel</button>
          </div>
        ))}
      </section>
      {friends.length > 0 ? (
        <section>
          <div className={styles.row}>
            <h2>Play a friend</h2>
            <select
              aria-label="Match length"
              value={matchLength}
              disabled={disabled}
              onChange={(event) => setMatchLength(Number(event.target.value) as MatchLength)}
            >
              {[1, 3, 5, 7, 9].map((length) => (
                <option key={length} value={length}>First to {length}</option>
              ))}
            </select>
          </div>
          <div className={styles.pace} role="group" aria-label="Challenge type">
            <button aria-pressed={!byTurn} onClick={() => setByTurn(false)}>Live</button>
            <button aria-pressed={byTurn} onClick={() => setByTurn(true)}>Play by turns</button>
          </div>
          <small>{byTurn
            ? "Invite a friend for 7 days. Take turns on your own time from Friends."
            : "Keep the tab open while your friend joins. Live invites last 5 minutes."}</small>
          {notice && <p role="status">{notice}</p>}
          {friends.map((friend) => (
            <div key={friend.id} className={styles.row}>
              <Player user={friend} note={score(records.get(friend.id))} />
              <button
                className="primary"
                disabled={disabled || sent.some((item) => item.friend.id === friend.id)
                  || invites.some((item) => item.host.id === friend.id)}
                aria-label={`${byTurn ? "Invite" : "Challenge"} ${friend.username}`}
                onClick={async () => {
                  if (!byTurn) return onInvite(friend);
                  setNotice("");
                  if (await social.inviteByTurn(friend, matchLength)) {
                    setNotice(`Invited @${friend.username}. You can leave this screen.`);
                  }
                }}
              >{byTurn ? "Invite" : "Challenge"}</button>
              <button
                className={styles.remove}
                title="Remove friend"
                aria-label={`Remove ${friend.username} from friends`}
                disabled={disabled}
                onClick={() => {
                  if (window.confirm(`Remove ${friend.username} from friends?`)) social.remove(friend.id);
                }}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
                  <circle cx="9" cy="7" r="4" />
                  <path d="M2 21v-2a7 6 0 0 1 14 0v2M16 10h6" />
                </svg>
              </button>
            </div>
          ))}
        </section>
      ) : !outgoing.length && !incoming.length && (
        <p>Send a friend request by username. Once they accept, you can challenge them here.</p>
      )}
      {recent.length > 0 && (
        <details className={styles.history}>
          <summary>Recent results · {recent.length}</summary>
          {recent.map(renderMatch)}
        </details>
      )}
      {opponents.length > 0 && (
        <details className={styles.history}>
          <summary>All opponents · {opponents.length}</summary>
          <p>Your rated matches, with your points shown first.</p>
          {opponents.map((record) => (
            <div key={record.user.id} className={styles.row}>
              <Player user={record.user} note={score(record)} />
              {status.has(record.user.id) ? (
                <small>{status.get(record.user.id)}</small>
              ) : (
                <button
                  disabled={disabled}
                  aria-label={`Add ${record.user.username} as a friend`}
                  onClick={() => social.request(record.user.username)}
                >Add friend</button>
              )}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
