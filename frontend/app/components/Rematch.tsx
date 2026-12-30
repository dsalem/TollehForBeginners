"use client";

import { useEffect, useRef, useState } from "react";
import type { Social } from "../lib/useSocial";
import { deviceSeed, type DiceStart } from "../lib/diceRecord";
import styles from "./FriendsPanel.module.css";

export type ReadyRematch = {
  status: "ready"; lobby_code: string; player_id: string; game_id: string; player_color: "WHITE" | "BLACK";
};
type Offer =
  | { status: "available" }
  | { status: "invited" | "waiting"; lobby_code: string; dice: DiceStart; by_turn: boolean }
  | ReadyRematch;

type Props = {
  social: Social;
  gameId: string;
  playerId: string;
  onJoin: (code: string, seat: ReadyRematch) => void;
};

export default function Rematch({ social, gameId, playerId, onJoin }: Props) {
  const path = `/games/${gameId}/rematch?player_id=${encodeURIComponent(playerId)}`;
  const [offer, setOffer] = useState<Offer>({ status: "available" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const waitingFor = useRef<string | null>(null);
  const join = useRef(onJoin);
  join.current = onJoin;
  const { online } = social;

  useEffect(() => {
    if (busy || offer.status === "ready") return;
    let active = true;
    let pending = false;
    const check = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const data = await online<Offer>(path);
        if (!active) return;
        setOffer(data);
        // Opening a previous result must never switch matches automatically.
        if (data.status === "ready" && waitingFor.current === data.lobby_code) {
          waitingFor.current = null;
          join.current(data.lobby_code, data);
        } else if (data.status === "available" && waitingFor.current) {
          waitingFor.current = null;
          setError("Your rematch was declined or expired.");
        }
      } catch {
        // An intermittent polling failure should not hide the results.
      } finally {
        pending = false;
      }
    };
    void check();
    const timer = window.setInterval(check, 4000);
    document.addEventListener("visibilitychange", check);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [online, path, busy, offer.status]);

  async function respond(action: "offer" | "accept" | "cancel") {
    setBusy(true);
    setError("");
    try {
      const dice = action === "offer" ? await social.prepareDice() : undefined;
      const guest_seed = action === "accept" ? deviceSeed() : undefined;
      const lobby_code = offer.status === "available" ? undefined : offer.lobby_code;
      const result = await online<Offer>(path, {
        method: "POST", body: JSON.stringify({ action, lobby_code, dice, guest_seed }),
      });
      if (result.status === "waiting" && dice) {
        social.ledger.rememberHost(result.lobby_code, dice);
        waitingFor.current = result.lobby_code;
      } else if (result.status === "ready" && offer.status === "invited" && guest_seed) {
        social.ledger.pin(result.game_id, {
          commitment: offer.dice.commitment,
          client_seed: offer.dice.client_seed + ":" + guest_seed,
        });
        onJoin(result.lobby_code, result);
      } else {
        waitingFor.current = null;
      }
      setOffer(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t update the rematch.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.rematch} aria-label="Rematch">
      {offer.status === "available" && (
        <button disabled={busy} onClick={() => respond("offer")}>Offer rematch</button>
      )}
      {offer.status === "waiting" && (
        <p>Rematch sent. {offer.by_turn
          ? "Continue here or return through Friends within 7 days."
          : "Keep this screen open for up to 5 minutes."}</p>
      )}
      {offer.status === "invited" && (
        <button disabled={busy} className="primary" onClick={() => respond("accept")}>
          Accept rematch
        </button>
      )}
      {(offer.status === "waiting" || offer.status === "invited") && (
        <button disabled={busy} onClick={() => respond("cancel")}>
          {offer.status === "waiting" ? "Cancel rematch" : "Decline"}
        </button>
      )}
      {offer.status === "ready" && (
        <button disabled={busy} onClick={() => onJoin(offer.lobby_code, offer)}>
          Open rematch
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
