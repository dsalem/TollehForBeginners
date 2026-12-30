import { useEffect, useRef, useState } from "react";
import type { BoardState, DiceRoll, PlayerColor } from "../lib/boardAdapter";
import { opponent } from "../lib/turnPlayback";
import TurnActionButton from "./TurnActionButton";

export type Resignation = {
  player: PlayerColor;
  multiplier: 1 | 2;
  game_number: number;
  turn_index: number;
  points: number;
  dice_roll: DiceRoll | null;
};

type Position = {
  current_turn: PlayerColor;
  board_state: BoardState;
  match_length: number;
  cube_value: number;
  score: Record<PlayerColor, number>;
  resignation_offer?: Resignation | null;
  resignations?: Resignation[];
};

type Props = {
  game: Position;
  screen: "menu" | "resign" | null;
  canResign: boolean;
  waiting: boolean;
  draft: boolean;
  busy: boolean;
  name: (player: PlayerColor) => string;
  onScreen: (screen: Props["screen"]) => void;
  onLeave: () => void;
  saved: boolean;
  onSettings: () => void;
  onDecision: (multiplier: 1 | 2, accept?: boolean) => Promise<void>;
};

const points = (n: number) => `${n} ${n === 1 ? "point" : "points"}`;

export default function GameMenu({
  game, screen, waiting, canResign, draft, busy, name, onScreen, onLeave, onDecision, saved, onSettings,
}: Props) {
  const previous = useRef(game);
  const [notice, setNotice] = useState("");
  const offer = game.resignation_offer;
  const player = game.current_turn;
  const other = opponent(player);
  const dialog = useRef<HTMLDialogElement>(null);
  const [choice, setChoice] = useState<1 | 2>(1);
  const [error, setError] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const open = offer ? !waiting && !inspecting : !!screen;

  useEffect(() => {
    const before = previous.current;
    previous.current = game;
    if (!offer) setInspecting(false);
    const end = game.resignations?.at(-1);
    if (end && end.game_number !== before.resignations?.at(-1)?.game_number) {
      setNotice(`${name(end.player)} resigned · ${name(opponent(end.player))} +${end.points}`);
    } else if (before.resignation_offer && !offer) {
      setNotice("Resignation declined · Play continues");
    }
  }, [game, offer, name]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const node = dialog.current;
    if (!node || !open) return;
    setChoice(1);
    setError("");
    node.showModal();
    return () => node.close();
  }, [open, screen, !!offer]);

  if (waiting) return <div className="cube-reopen" role="status">Resignation offered · Waiting for opponent…</div>;
  if (offer && inspecting) return (
    <button className="cube-reopen" onClick={() => setInspecting(false)}>Review resignation</button>
  );
  if (!open) return notice ? <div className="cube-notice" role="status">{notice}</div> : null;

  const multiplier = offer?.multiplier ?? choice;
  const stake = game.cube_value;
  const award = stake * multiplier;
  const total = game.score[other] + award;
  const matchOver = total >= game.match_length;
  const singleWins = game.score[other] + stake >= game.match_length;
  const hasOff = game.board_state.borne_off_counts[player] > 0;
  const close = () => offer ? setInspecting(true) : onScreen(null);
  const decide = async (accept?: boolean) => {
    setError("");
    try {
      await onDecision(multiplier, accept);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update this game.");
    }
  };
  const title = offer ? `${name(player)} offers to resign`
    : screen === "menu" ? "Game menu" : "Resign this game?";

  return (
    <dialog className="paper cube-dialog resign-dialog" ref={dialog} aria-labelledby="game-menu-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}>
      <div className="eyebrow">
        {name("WHITE")} {game.score.WHITE} · {name("BLACK")} {game.score.BLACK} · First to {game.match_length}
      </div>
      <h2 id="game-menu-title">{title}</h2>
      {screen === "menu" && !offer ? (
        <div className="game-menu-actions">
          <button className="primary" onClick={close}>Back to game</button>
          <button onClick={onSettings}>Table settings</button>
          <button disabled={!canResign} onClick={() => onScreen("resign")}>Resign game</button>
          {!canResign && <small>You can resign on your turn.</small>}
          <button className="cube-inspect" disabled={busy} onClick={onLeave}>{saved ? "Save & leave" : "Leave match"}</button>
        </div>
      ) : (
        <>
          {!offer && !singleWins && !hasOff && (
            <div className="resign-choices" role="group" aria-label="Resignation value">
              {([1, 2] as const).map((value) => (
                <button key={value} disabled={busy} aria-pressed={choice === value}
                  onClick={() => { setChoice(value); setError(""); }}>
                  {value === 1 ? "Single" : "Double (gammon)"}
                  <span>{points(value * stake)}</span>
                </button>
              ))}
            </div>
          )}
          {!offer && (singleWins || hasOff) && (
            <p>{singleWins ? "A single wins the match." : "With a checker off, only a single is possible."}</p>
          )}
          <p aria-live="polite">
            {offer && (multiplier === 1 ? "Single · " : "Gammon · ")}
            <strong>{name(other)} +{points(award)}</strong> · Cube ×{stake}<br />
            {matchOver ? "This ends the match." : `Next game · ${name(player)} ${game.score[player]} · ${name(other)} ${total}`}
          </p>
          {draft && !offer && <small>Unfinished moves are discarded if accepted.</small>}
          {error && <p role="alert">{error}</p>}
          <div className="cube-options">
            {offer ? (
              <>
                <TurnActionButton disabled={busy} onClick={() => decide(false)}>Decline</TurnActionButton>
                <TurnActionButton disabled={busy} className="cube-take" onClick={() => decide(true)}>Accept · +{award}</TurnActionButton>
              </>
            ) : (
              <>
                <button disabled={busy} onClick={close}>Cancel</button>
                <TurnActionButton disabled={busy || !canResign} className="cube-pass" onClick={() => decide()}>
                  {busy ? "Sending…" : `Resign for ${points(award)}`}
                </TurnActionButton>
              </>
            )}
          </div>
          {offer && <button className="cube-inspect" disabled={busy} onClick={close}>View board</button>}
        </>
      )}
    </dialog>
  );
}
