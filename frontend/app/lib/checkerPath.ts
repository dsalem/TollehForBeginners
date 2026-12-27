type Position = { x: number; y: number };

// Work in screen coordinates so turning the board around also turns the
// curve around. Positive y points down, toward the middle from the far row.
export function checkerPath(from: Position, to: Position, middleY: number) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const far = from.y < middleY;
  const crosses = far !== to.y < middleY;
  const arc = Math.min(62, Math.hypot(dx, dy) * 0.22);
  const bendX = crosses && Math.abs(dy) > Math.abs(dx) ? arc * 0.65 : 0;
  const bendY = far ? arc : -arc;
  return (t: number) => {
    const ease = t * t * (3 - 2 * t);
    const lift = 4 * ease * (1 - ease);
    return {
      x: from.x + dx * ease + bendX * lift,
      y: from.y + dy * ease + bendY * lift,
      ease,
      lift,
    };
  };
}

// Read the same timeline in reverse for Undo. Swapping endpoints would bend
// crossovers the wrong way and lose the relative timing of a hit.
export function flightTimeline(distance: number, hit: boolean, reverse = false) {
  const duration = 465 + Math.min(205, distance * 0.48);
  const impact = duration * 0.83;
  const toBar = 385;
  const end = hit ? impact + toBar : duration;
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  return {
    end,
    sample(elapsed: number) {
      const time = reverse ? end - elapsed : elapsed;
      return {
        checker: clamp(time / duration),
        victim: hit ? clamp(1 - (end - time) / toBar) : 0,
      };
    },
  };
}
