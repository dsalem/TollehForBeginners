import type { PlayerColor } from "../lib/boardAdapter";
import { compareLuck, impact, signedPoints, type MatchLuck as Analysis } from "../lib/matchLuck";
import styles from "./MatchLuck.module.css";
import WinChart from "./WinChart";

type Props = {
  hasResignations: boolean;
  analysis: Analysis | "failed" | null;
  history: { player: PlayerColor; game_number?: number }[];
  openings?: number[];
  first: PlayerColor;
  winner: PlayerColor;
  names: Record<PlayerColor, string>;
  onRetry: () => void;
  onTurn: (index: number) => void;
};

export default function MatchLuck({
  analysis,
  hasResignations,
  history,
  openings,
  names,
  first,
  winner,
  onTurn,
  onRetry,
}: Props) {
  if (!analysis) return <p className={styles.loading}>Comparing dice and moves…</p>;
  const result = analysis !== "failed" && compareLuck(analysis.turns, history, winner);
  if (analysis === "failed" || !result) {
    return (
      <div className={styles.loading}>
        Dice comparison unavailable. <button onClick={onRetry}>Retry</button>
      </div>
    );
  }
  const players: PlayerColor[] = [first, first === "WHITE" ? "BLACK" : "WHITE"];
  const { sides, luckier, diceGap, betterPlay, playGap, factor, swing } = result;
  const subject = (color: PlayerColor) => {
    const name = names[color];
    return name === "Opponent" ? "Your opponent" : name === "Computer" ? "The computer" : name;
  };
  const costliest = sides[first].biggestCost;
  const keyTurns = [
    { index: swing, label: "Biggest dice swing", move: false },
    { index: costliest, label: "Costliest move", move: true },
    { index: sides[players[1]].biggestCost, label: "Costliest move", move: true },
  ].filter((row) => row.index >= 0);
  return (
    <section className={styles.summary} aria-label="Dice and moves">
      <h2>
        {luckier ? (
          <>
            {subject(luckier)} {names[luckier] === "You" ? "were" : "was"} luckier by{" "}
            {diceGap.toFixed(1)} {diceGap === 1 ? "point" : "points"}
          </>
        ) : (
          "Dice luck was even"
        )}
      </h2>
      <p>Estimated {analysis.basis} win chance · percentage points</p>
      <WinChart analysis={analysis} history={history} openings={openings} first={first}
        name={names[first]} onTurn={onTurn} />
      <table aria-label="Estimated effects on win chance">
        <thead>
          <tr>
            <th scope="col">
              {history.length} {history.length === 1 ? "turn" : "turns"}
            </th>
            {players.map((p) => (
              <th scope="col" key={p}>
                {names[p]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Dice luck</th>
            {players.map((p) => (
              <td key={p} data-edge={p === luckier}>
                {signedPoints(sides[p].dice)}
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">Lost on moves</th>
            {players.map((p) => (
              <td key={p} data-edge={p === betterPlay}>
                {sides[p].cost.toFixed(1)}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      <p className={styles.readout}>
        {betterPlay ? (
          <>
            {subject(betterPlay)} gained {playGap.toFixed(1)} {playGap === 1 ? "point" : "points"} from better moves.
          </>
        ) : (
          "Both sides lost the same amount on moves."
        )}{" "}
        {hasResignations ? (
          "Only completed checker turns count. Resignations and unplayed rolls are excluded."
        ) : analysis.drops > 0 ? (
          "A pass ended a game. See Cube review for the doubling decisions."
        ) : factor === "unclear" ? (
          "These estimates alone don’t explain the result."
        ) : factor === "equal" ? (
          "Moves and dice had equal estimated impact."
        ) : (
          <strong>{factor === "dice" ? "Dice" : "Moves"} had the larger estimated impact.</strong>
        )}
      </p>
      <details>
        <summary>
          {keyTurns.length ? "Key turns and calculation" : "How this is calculated"}
        </summary>
        {keyTurns.map(({ index, label, move }) => {
          const { dice, cost } = impact(analysis.turns[index]);
          return (
            <button key={label + index} onClick={() => onTurn(index)}>
              <span>
                {label}
                <small>
                  Turn {index + 1} · {names[history[index].player]}
                </small>
              </span>
              <strong>{signedPoints(move ? -cost : dice)} ›</strong>
            </button>
          );
        })}
        <p>
          {analysis.method === "gnu" ? "GNU Backgammon" : "The basic evaluator"} estimates both
          sides the same way. Dice luck compares the best play on each roll with the average best
          play over 36 outcomes. The opening roll uses 30 non-tied outcomes and includes the
          advantage of starting.
        </p>
        <p>
          A 40% chance before rolling, 55% with the best play and 50% after the actual move means
          +15 from dice and 5 lost on moves. Lower move loss is better. We add these changes across
          turns, so totals can exceed 100. These are estimates and may not fully explain the final score.
        </p>
        <p>
          {analysis.basis === "match"
            ? "Each estimate uses the score and cube at that turn, holding the cube fixed."
            : "This comparison uses each game’s win chance without match scoring."}{" "}
          Cube decisions are excluded. The deeper move review can give different estimates.
        </p>
      </details>
    </section>
  );
}
