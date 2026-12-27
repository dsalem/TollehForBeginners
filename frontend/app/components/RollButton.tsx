type Props = {
  rolling: boolean;
  disabled: boolean;
  onRoll: () => void;
  onBoard?: boolean;
};

export default function RollButton({ rolling, disabled, onRoll, onBoard }: Props) {
  return (
    <button
      type="button"
      className={`roll-button ${onBoard ? "roll-on-board" : "roll-in-panel"}`}
      aria-keyshortcuts="Space"
      aria-busy={rolling}
      disabled={disabled || rolling}
      onClick={onRoll}
      title="Roll dice (Space)"
    >
      <svg viewBox="0 0 58 44" fill="#8e2b22" aria-hidden="true">
        <g transform="translate(17 17) rotate(-18)">
          <rect x="-13" y="-12" width="26" height="27" rx="6" fill="#c8a465" />
          <rect x="-13" y="-14" width="26" height="26" rx="6" fill="#fff7df" />
          <circle cx="-6" cy="-7" r="2.6" />
          <circle cy="-1" r="2.6" />
          <circle cx="6" cy="5" r="2.6" />
        </g>
        <g transform="translate(39 24) rotate(13)">
          <rect x="-14" y="-13" width="28" height="29" rx="6" fill="#bb965c" />
          <rect x="-14" y="-15" width="28" height="28" rx="6" fill="white" />
          <circle cx="-7" cy="-8" r="2.6" />
          <circle cx="7" cy="-8" r="2.6" />
          <circle cy="-1" r="2.6" />
          <circle cx="-7" cy="6" r="2.6" />
          <circle cx="7" cy="6" r="2.6" />
        </g>
      </svg>
      {rolling ? "Rolling…" : "Roll dice"}
      {!onBoard && !rolling && <kbd>Space</kbd>}
    </button>
  );
}
