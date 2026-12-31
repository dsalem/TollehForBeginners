import { useEffect, useRef, useState } from "react";
import type { BoardState, PlayerColor } from "../lib/boardAdapter";
import { offlineRisk } from "../lib/offlineRisk";
import { gameLabel, hitChance, type HitRisk, type GameResult } from "../lib/coaching";

type RiskProps = {
  offlineBoard: BoardState | null;
  body: string;
  request: (path: string, init: RequestInit) => Promise<HitRisk>;
  complete: boolean;
};

export function useRiskPreview({ body, request, complete, offlineBoard }: RiskProps) {
  const [result, setResult] = useState<{ body: string; risk: HitRisk | null }>();
  useEffect(() => {
    if (!body) return;
    let current = true;
    const timer = window.setTimeout(() => {
      if (offlineBoard) {
        setResult({ body, risk: offlineRisk(offlineBoard, "WHITE") });
        return;
      }
      request("/practice/risk", { method: "POST", body }).then(
        risk => { if (current) setResult({ body, risk }); },
        () => { if (current) setResult({ body, risk: null }); },
      );
    }, 130);
    return () => { current = false; window.clearTimeout(timer); };
  }, [body, request, offlineBoard]);
  const risk = result?.body === body ? result.risk : undefined;
  if (!body) return null;
  return (
    <div className="hit-preview" role="status" data-safe={risk?.hit_count === 0}>
      {risk === undefined ? "Checking hit odds…" : risk === null ? "Hit odds unavailable" :
        !risk.contact ? "No more hits possible. It’s a race." :
        <>
          <strong>{complete ? "Hit risk" : "If you stopped here"} · {hitChance(risk)}</strong>
          <small>{risk.hit_count} of {risk.total} rolls allow a hit.</small>
          {risk.points.length > 0 && <small>{risk.points.filter(p => p.count > 0).map(p =>
            `Point ${p.point} · ${p.count}/${risk.total}`).join("  ·  ")}</small>}
        </>}
    </div>
  );
}

type RecapProps = { games: GameResult[]; name: (player: PlayerColor) => string };
export function GameRecap({ games, name }: RecapProps) {
  if (!games.length) return null;
  return (
    <details className="game-recap">
      <summary>Game scores · {games.length} completed</summary>
      <table>
        <thead><tr><th>Game</th><th>Result</th><th>{name("WHITE")}</th><th>{name("BLACK")}</th></tr></thead>
        <tbody>{games.map(g => <tr key={g.game_number}>
          <td>{g.game_number}</td><td>{gameLabel(g)} · {name(g.game_winner)} +{g.points_won}</td>
          <td>{g.score_after.WHITE}</td><td>{g.score_after.BLACK}</td>
        </tr>)}</tbody>
      </table>
    </details>
  );
}

export function GameBreak({ result, name, crawford, next }: {
  result: GameResult; name: RecapProps["name"]; crawford: boolean; next: () => void;
}) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dlg = el.current!;
    dlg.showModal();
    return () => dlg.close();
  }, []);
  return (
    <dialog className="paper game-break" ref={el} aria-labelledby="game-break-title" onCancel={next}>
      <span className="eyebrow">Game {result.game_number} · {gameLabel(result)} · Cube ×{result.cube_value}</span>
      <h2 id="game-break-title">{name(result.game_winner)} +{result.points_won} {result.points_won === 1 ? "point" : "points"}</h2>
      <div>{name("WHITE")} <b>{result.score_after.WHITE}</b> – <b>{result.score_after.BLACK}</b> {name("BLACK")}</div>
      {crawford && <p>It’s the Crawford game next. Doubling is locked for one game.</p>}
      <button className="primary" onClick={next}>Continue to game {result.game_number + 1}</button>
    </dialog>
  );
}
