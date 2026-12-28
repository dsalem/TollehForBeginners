import type { DiceRoll, PlayerColor } from "../lib/boardAdapter";

export type ReviewScope = "mistakes" | "turns";

type Props = {
  turns: { player: PlayerColor; dice_roll: DiceRoll }[];
  mistakes: number[];
  index: number;
  scope: ReviewScope;
  onSelect: (index: number, scope: ReviewScope) => void;
  cubeLabels?: string[];
  onCube?: (index: number) => void;
};

export default function ReviewTurnPicker({ turns, mistakes, index, scope, onSelect, cubeLabels, onCube }: Props) {
  const step = scope === "mistakes" ? "mistake" : "turn";
  const position = scope === "mistakes" ? mistakes.indexOf(index) : index;
  const count = scope === "mistakes" ? mistakes.length : turns.length;
  const jump = (to: number) => onSelect(scope === "mistakes" ? mistakes[to] : to, scope);
  const option = (i: number, group: ReviewScope) => {
    const { player, dice_roll } = turns[i];
    return (
      <option key={i} value={`${group}/${i}`}>
        Before turn {i + 1} · {player === "WHITE" ? "White" : "Black"} · {dice_roll.die_1}–{dice_roll.die_2}
      </option>
    );
  };
  return (
    <div className="turn-picker">
      <button
        type="button"
        aria-label={`Previous ${step}`}
        disabled={position <= 0}
        onClick={() => jump(position - 1)}
      >
        ‹
      </button>
      <select
        aria-label="Review position"
        value={`${scope}/${index}`}
        onChange={(event) => {
          const [group, i] = event.target.value.split("/");
          if (group === "cube") return onCube?.(Number(i));
          onSelect(Number(i), group === "mistakes" ? "mistakes" : "turns");
        }}
      >
        {mistakes.length > 0 && (
          <optgroup label="Mistakes">
            {mistakes.map((i) => option(i, "mistakes"))}
          </optgroup>
        )}
        {!!cubeLabels?.length && (
          <optgroup label="Cube decisions">
            {cubeLabels.map((label, i) => <option key={i} value={`cube/${i}`}>{label}</option>)}
          </optgroup>
        )}
        <optgroup label="All turns">{turns.map((_, i) => option(i, "turns"))}</optgroup>
      </select>
      <button
        type="button"
        aria-label={`Next ${step}`}
        disabled={position + 1 >= count}
        onClick={() => jump(position + 1)}
      >
        ›
      </button>
    </div>
  );
}
