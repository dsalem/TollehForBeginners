import { useRef, type PointerEvent, type ReactNode } from "react";

type Props = {
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  onClick: () => void;
};

function insideButton(event: PointerEvent<HTMLButtonElement>) {
  const hit = document.elementFromPoint(event.clientX, event.clientY);
  return event.currentTarget.contains(hit);
}

type TurnButtonProps = Pick<Props, "disabled" | "onClick">;

export function UndoButton(props: TurnButtonProps) {
  return (
    <TurnActionButton className="turn-undo" {...props}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9 4 3 10l6 6M3 10h11a7 7 0 0 1 7 7v2" />
      </svg>
      Undo
    </TurnActionButton>
  );
}

export function FinishTurnButton({ pass, busy, ...props }: TurnButtonProps & { pass: boolean; busy?: boolean }) {
  return (
    <TurnActionButton className="primary turn-finish" {...props}>
      {!busy && (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m4 12 5 5L20 6" />
        </svg>
      )}
      {busy ? "Checking move…" : pass ? "Pass turn" : "Finish turn"}
    </TurnActionButton>
  );
}

/** Touch browsers can redirect a tap in the gap to a nearby button and
 * adjust the click coordinates. Check the original pointer events instead. */
export default function TurnActionButton({ onClick, ...props }: Props) {
  const press = useRef<number | "released" | null>(null);
  return (
    <button
      type="button"
      {...props}
      onPointerDown={(event) => {
        press.current = event.button === 0 && insideButton(event) ? event.pointerId : null;
      }}
      onPointerUp={(event) => {
        press.current =
          press.current === event.pointerId && insideButton(event) ? "released" : null;
      }}
      onPointerCancel={() => { press.current = null; }}
      onClick={(event) => {
        // Keyboard and assistive activations have no pointer sequence.
        const activate = event.detail === 0 || press.current === "released";
        press.current = null;
        if (activate) onClick();
      }}
    />
  );
}
