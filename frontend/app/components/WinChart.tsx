import { useState } from "react";
import { winSeries } from "../lib/coaching";
import type { PlayerColor } from "../lib/boardAdapter";
import type { MatchLuck } from "../lib/matchLuck";

type Props = {
  analysis: MatchLuck;
  history: { player: PlayerColor; game_number?: number }[];
  openings?: number[];
  first: PlayerColor;
  name: string;
  onTurn: (index: number) => void;
};

const pct = (p: number) => Math.round(p * 100) + "%";
export default function WinChart({ analysis, history, openings, first, name, onTurn }: Props) {
  const points = winSeries(analysis.turns, history, first, openings);
  const [selected, select] = useState<number | null>(null);
  if (!points.length) return null;
  const biggest = points.reduce((a, b) =>
    Math.abs(a.after - a.before) >= Math.abs(b.after - b.before) ? a : b);
  const point = points[selected ?? biggest.index] ?? biggest;
  const x = (i: number) => (300 * i) / points.length;
  const y = (p: number) => 84 - p * 78;
  const path = points.map((p, i) =>
    (points[i - 1]?.game !== p.game ? `M${x(i)},${y(p.before)} ` : "") +
    `L${x(i + 1)},${y(p.after)}`).join(" ");
  return (
    <section className="win-chart" aria-label="Win probability by turn">
      <div className="chart-heading">
        <strong>{name === "You" ? "Your" : name + "’s"} {analysis.basis} win chance</strong>
        <span>{pct(point.before)} → {pct(point.after)}</span>
      </div>
      <div className="chart-plot">
        <svg viewBox="0 0 300 90" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 45H300" stroke="#8da29a" strokeDasharray="4 4" />
          {points.map((p, i) => !!i && points[i - 1].game !== p.game && (
            <path key={i} d={`M${x(i)} 5V85`} stroke="#b6a476" strokeDasharray="3 3" />
          ))}
          <path d={path} fill="none" stroke="#126054" strokeWidth="2.5" strokeLinejoin="round" />
          <path d={`M${x(point.index + 1)} 4V86`} stroke="#a56024" />
          <circle cx={x(point.index + 1)} cy={y(point.after)} r="4" fill="#b26a20" stroke="white" />
        </svg>
        {points.length > 1 && <input type="range" min="1" max={points.length} value={point.index + 1}
          style={{ marginLeft: `${100 / points.length}%`, width: `${100 - 100 / points.length}%` }}
          aria-label="Select turn on win chart"
          aria-valuetext={`Turn ${point.index + 1}, ${pct(point.before)} to ${pct(point.after)}`}
          onChange={(e) => select(Number(e.target.value) - 1)} />}
      </div>
      <div className="chart-heading">
        <small>{point === biggest ? "Biggest swing" : `Game ${point.game}`} · Turn {point.index + 1}</small>
        <button onClick={() => onTurn(point.index)}>Review turn ›</button>
      </div>
    </section>
  );
}
