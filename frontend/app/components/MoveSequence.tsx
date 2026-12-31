import { moveToLabel, type SingleCheckerMovePayload as Move } from "../lib/boardAdapter";

// Keep each step together when a long play wraps, including bar entries and bear-offs.
export default function MoveSequence({ turn }: { turn: { moves: Move[] } }) {
  if (!turn.moves.length) return <>Pass</>;
  const steps: { label: string; count: number }[] = [];
  for (const move of turn.moves) {
    const label = moveToLabel(move);
    const previous = steps.at(-1);
    if (previous?.label === label) previous.count++;
    else steps.push({ label, count: 1 });
  }
  return (
    <span className="move-sequence">
      {steps.map(({ label, count }, i) => (
        <span key={i}>{label}{count > 1 && ` ×${count}`}</span>
      ))}
    </span>
  );
}
