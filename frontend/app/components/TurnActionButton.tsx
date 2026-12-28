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
