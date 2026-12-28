import { useEffect, useRef, useState } from "react";
import type { PlayerColor } from "../lib/boardAdapter";
import { opponent } from "../lib/turnPlayback";
import TurnActionButton from "./TurnActionButton";

type Position = {
  current_turn: PlayerColor;
  cube_value: number;
  cube_owner: PlayerColor | null;
  cube_offered_by: PlayerColor | null;
  cube_block_reason: string | null;
  is_crawford: boolean;
  score: Record<PlayerColor, number>;
  match_length: number;
  turn_history: unknown[];
};

type Props = {
  game: Position;
  name: (player: PlayerColor) => string;
  canOffer: boolean;
  confirming: boolean;
  incoming: boolean;
  busy: boolean;
  error: string | null;
  onConfirm: (open: boolean) => void;
  onOffer: () => void;
  onRespond: (action: "accept" | "reject") => void;
};

function CubeFace({ value }: { value: number }) {
  return <span className="cube-face" aria-hidden="true">{value}</span>;
}

export function CubeRail({ value, owner, locked, reason }: {
  value: number; owner: string | null; locked?: boolean; reason?: string | null;
}) {
  const description = locked ? "Crawford game. No doubling this game."
    : `Cube ×${value} · ${owner ?? "Centered"}`;
  return (
    <div className={`cube-rail${locked ? " cube-locked" : ""}`} role="img"
      aria-label={description} title={reason ? `${description} · ${reason}` : description}>
      <CubeFace value={value} />
      <span>{locked ? "Crawford" : owner ?? "Center"}</span>
    </div>
  );
}

function CubeDecision({
  game, name, incoming, busy, error, onConfirm, onOffer, onRespond,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [minimized, setMinimized] = useState(false);
  const value = game.cube_value;
  const mover = game.current_turn;
  const receiver = name(opponent(mover));
  const roller = name(mover);
  const forMatch = Math.min(game.score.WHITE, game.score.BLACK) + value * 2 >= game.match_length;
  const rollerInText = roller === "Computer" ? "the computer" : roller === "Opponent" ? "your opponent" : roller;
  const take = receiver === "You" ? "If you take" : roller === "You" ? "If they take" : `If ${receiver} takes`;
  const owner = receiver === "You" ? "you own" : "they own";
  const verb = value === 1 ? "double" : "redouble";
  const close = () => incoming ? setMinimized(true) : onConfirm(false);

  useEffect(() => {
    const node = dialog.current;
    if (!node || minimized) return;
    node.showModal();
    return () => node.close();
  }, [minimized]);

  if (minimized) {
    return (
      <button className="cube-reopen" onClick={() => setMinimized(false)}>
        Review {verb} to {value * 2}
      </button>
    );
  }
  return (
    <dialog
      className="paper cube-dialog"
      ref={dialog}
      aria-labelledby="cube-title"
      aria-describedby="cube-detail"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="cube-stakes" aria-hidden="true">
        <CubeFace value={value} />
        <svg viewBox="0 0 32 18"><path d="M2 9h27m-8-7 8 7-8 7" /></svg>
        <CubeFace value={value * 2} />
      </div>
      <div className="cube-copy">
        <div className="eyebrow">
          {name("WHITE")} {game.score.WHITE} · {name("BLACK")} {game.score.BLACK} · First to {game.match_length}
        </div>
        <h2 id="cube-title">
          {incoming
            ? `${name(mover)} offers a ${verb} to ${value * 2}`
            : `Offer a ${verb} to ${value * 2}?`}
        </h2>
        <p id="cube-detail">
          {take}, {forMatch ? <strong>this game decides the match</strong> : `${owner} the cube`}{" "}
          and {roller === "You" ? "you roll" : `${rollerInText} rolls`} next.{" "}
          A pass gives {roller === "You" ? "you" : rollerInText} {value} {value === 1 ? "point" : "points"}.
        </p>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="cube-options">
        {incoming ? (
          <>
            <TurnActionButton className="cube-take" disabled={busy} onClick={() => onRespond("accept")}>
              Take · play for {value * 2}
            </TurnActionButton>
            <TurnActionButton className="cube-pass" disabled={busy} onClick={() => onRespond("reject")}>
              Pass · lose {value}
            </TurnActionButton>
          </>
        ) : (
          <>
            <TurnActionButton className="cube-take" disabled={busy} onClick={onOffer}>
              Offer {verb}
            </TurnActionButton>
            <button disabled={busy} onClick={close}>Cancel</button>
          </>
        )}
      </div>
      {incoming && <button className="cube-inspect" disabled={busy} onClick={close}>View board</button>}
    </dialog>
  );
}

export default function DoublingCube(props: Props) {
  const { game, name, canOffer, confirming, incoming, onConfirm } = props;
  const { cube_value: value, cube_owner: owner, cube_offered_by: offered, is_crawford } = game;
  const previous = useRef(game);
  const [notice, setNotice] = useState("");

  // Includes immediate computer replies and online replies received by socket.
  useEffect(() => {
    const before = previous.current;
    previous.current = game;
    if (before === game || offered || before.turn_history.length !== game.turn_history.length) return;
    const mover = before.current_turn;
    if (value > before.cube_value && owner) {
      setNotice(`${name(owner)} took · Cube ×${value}`);
    } else if (game.score[mover] > before.score[mover]) {
      setNotice(`${name(opponent(mover))} passed · ${name(mover)} +${before.cube_value}`);
    }
  }, [game, name, offered, owner, value]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return (
    <>
      <CubeRail value={value} owner={owner && name(owner)} locked={is_crawford} reason={game.cube_block_reason} />
      {canOffer && (
        <button className="cube-offer" onClick={() => onConfirm(true)} aria-haspopup="dialog">
          <CubeFace value={value * 2} />
          {value === 1 ? "Double" : "Redouble"} to {value * 2}
        </button>
      )}
      {(incoming || confirming) && <CubeDecision key={offered} {...props} />}
      {offered && !incoming ? (
        <div className="cube-reopen" role="status">Double to {value * 2} · Waiting for opponent…</div>
      ) : notice && !offered ? (
        <div className="cube-notice" role="status">{notice}</div>
      ) : null}
    </>
  );
}
