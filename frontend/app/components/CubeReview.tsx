import { useEffect, useRef, useState } from "react";
import type { PlayerColor } from "../lib/boardAdapter";
import {
  cubeAction, cubeGroups, cubeHasCheckerTurn, cubeLabel, cubeSummary, cubeTitle, type CubeAction,
  type CubeDecision, type CubeReviewPage,
} from "../lib/cubeReview";

export function useCubeReview(
  id: string | null, request: (path: string) => Promise<CubeReviewPage>,
) {
  const [report, setReport] = useState<CubeReviewPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [index, setIndex] = useState<number | null>(null);
  useEffect(() => {
    setReport(null);
    setIndex(null);
    setFailed(false);
    if (!id) return;
    let cancelled = false;
    const load = async () => {
      let offset = 0;
      const rows: CubeDecision[] = [];
      while (!cancelled) {
        const page = await request(`/games/${id}/cube-review?offset=${offset}`);
        if (cancelled) return;
        rows.push(...page.decisions);
        setReport({ ...page, decisions: rows.slice() });
        if (page.next_offset === null) return;
        if (page.next_offset <= offset || page.next_offset > page.total) throw Error("Bad offset");
        offset = page.next_offset;
      }
    };
    void load().catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [id, request, retry]);

  const decisions = report?.decisions ?? [];
  return {
    report, decisions, failed, retry: () => setRetry((n) => n + 1), index, select: setIndex,
    current: id && index !== null ? decisions[index] : null,
  };
}

type Report = ReturnType<typeof useCubeReview>;
type Props = { review: Report; player: PlayerColor | null };

export function CubeReviewButton({ review, player, open }: Props & { open: (i: number) => void }) {
  const { report, decisions, failed } = review;
  if (failed) return <button className="cube-summary" onClick={review.retry}>Retry cube review</button>;
  if (!report || report.next_offset !== null) return (
    <div className="cube-summary" role="status">
      Analyzing cube decisions… {report && `${report.next_offset} / ${report.total}`}
    </div>
  );
  if (!decisions.length) return (
    <div className="cube-summary">
      {report.partial ? "Cube history unavailable for this older match." : "No doubling opportunities this match."}
    </div>
  );
  return (
    <button
      type="button"
      className="cube-summary"
      aria-label="Review cube decisions"
      onClick={() => open(cubeGroups(decisions, player).first)}
    >
      <span>
        <b>{player ? "Your cube decisions" : "Cube decisions"}</b>
        <small>{report.partial && "Partial history · "}{cubeSummary(decisions, player)}</small>
      </span>
      <strong>Review ›</strong>
    </button>
  );
}

const opposite: Record<CubeAction, CubeAction> = {
  double: "roll", roll: "double", take: "pass", pass: "take",
};

function advice(d: CubeDecision) {
  const stake = d.cube_value;
  if (d.verdict === "close") return "Both choices give essentially the same chance to win the match.";
  if (d.too_good) return "Playing on keeps the chance of winning a gammon. A pass would settle the game at the current stake.";
  if (d.recommended === "take")
    return `Playing for ${2 * stake} gives better match chances than conceding ${stake} now. The player who takes owns the cube.`;
  if (d.recommended === "pass")
    return `Conceding ${stake} now leaves better match chances than risking ${2 * stake} on this game.`;
  if (d.recommended === "roll")
    return "Rolling keeps the option to double later. A double now lets the opponent choose whether to take control of the cube or pass.";
  return d.expected_response === "pass"
    ? `The opponent should pass. Winning ${stake} ${stake === 1 ? "point" : "points"} now is worth more than playing on at the current stake.`
    : `The opponent should take. Even if they do, playing for ${stake * 2} gives better match chances than rolling first.`;
}

function Chances({ decision: d }: { decision: CubeDecision }) {
  const error = d.verdict === "error";
  const cost = error && d.played_chance !== null && d.alternative_chance !== null
    ? (d.alternative_chance - d.played_chance) * 100 : null;
  const choice = (action: CubeAction, chance: number | null, played: boolean) => (
    <div data-best={d.verdict !== "close" && d.recommended === action}>
      <small>{played ? "Played" : error ? "Recommended" : "Alternative"}</small>
      <b>{cubeAction(action, d.cube_value)}</b>
      {chance !== null && <strong>{(100 * chance).toFixed(2)}%</strong>}
    </div>
  );
  return (
    <>
      <div className="cube-comparison">
        {choice(d.action, d.played_chance, true)}
        {choice(opposite[d.action], d.alternative_chance, false)}
      </div>
      {d.played_chance !== null && (
        <small>Match win chance{cost !== null && <b> · {cost.toFixed(2)} percentage points lost</b>}</small>
      )}
    </>
  );
}

export function CubeReviewPanel({
  review, player, name, close, length, onTurn,
}: Props & { name: (p: PlayerColor) => string; close: () => void; length: number; onTurn: (i: number) => void }) {
  const { current: d, decisions, select, index } = review;
  const { focus, personal, all } = cubeGroups(decisions, player);
  const [scope, setScope] = useState(() =>
    index === null || focus.includes(index) ? "key" : personal.includes(index) ? "mine" : "all"
  );
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [index]);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) close();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [close]);
  if (!d || index === null) return null;
  const group = scope === "key" ? focus : scope === "mine" ? personal : all;
  const at = group.indexOf(index);
  const options = (key: string, label: string, indices: number[]) => (
    <optgroup label={label}>
      {indices.map((i) => {
        const row = decisions[i];
        return (
          <option key={i} value={`${key}/${i}`}>
            {cubeLabel(row, name(row.player))}
          </option>
        );
      })}
    </optgroup>
  );
  return (
    <section ref={panel} className="paper cube-review" aria-label="Cube review">
      <div className="cube-review-head">
        <b>Cube review · {at + 1} of {group.length}</b>
        <button onClick={close}>Results</button>
      </div>
      <div className="turn-picker">
        <button aria-label="Previous cube decision" disabled={at <= 0} onClick={() => select(group[at - 1])}>‹</button>
        <select
          aria-label="Cube decision" value={`${scope}/${index}`}
          onChange={(event) => {
            if (event.target.value === "turn") return onTurn(d.turn_index);
            const [key, i] = event.target.value.split("/");
            setScope(key);
            select(Number(i));
          }}
        >
          {options("key", focus.length < personal.length ? "Key decisions" : player && personal.length ? "Your decisions" : "All decisions", focus)}
          {focus.length < personal.length && options("mine", player ? "All your decisions" : "All decisions", personal)}
          {personal.length > 0 && personal.length < all.length && options("all", "Both players", all)}
          {cubeHasCheckerTurn(d) && (
            <optgroup label="After the cube decision">
              <option value="turn">Review checker play · Turn {d.turn_index + 1}</option>
            </optgroup>
          )}
        </select>
        <button aria-label="Next cube decision" disabled={at + 1 >= group.length} onClick={() => select(group[at + 1])}>›</button>
      </div>
      <div aria-live="polite" data-verdict={d.verdict} className="cube-verdict">
        <span>
          Game {d.game_number} · {name("WHITE")} {d.score.WHITE} · {name("BLACK")} {d.score.BLACK} · First to {length}
        </span>
        <h2>{cubeTitle(d)}</h2>
        <Chances decision={d} />
        <p>{advice(d)}</p>
        <small>
          {d.source === "gnu" ? "GNU Backgammon" : "Basic estimate"} · Before the roll
          {d.action === "double" && (d.response === "take" ? " · Taken" : " · Passed")}
        </small>
      </div>
    </section>
  );
}
