export function animate(
  duration: number,
  frame: (ms: number) => void,
  done?: () => void,
  speed?: () => number,
) {
  let previous = performance.now();
  let elapsed = 0;
  let id: number;
  function tick(now: number) {
    // Scale only the time since the last frame so a speed change never
    // jumps over the part of a move that has already played.
    const delta = Math.max(0, now - previous);
    previous += delta;
    elapsed = Math.min(duration, elapsed + delta * (speed?.() ?? 1));
    frame(elapsed);
    if (elapsed < duration) id = requestAnimationFrame(tick);
    else done?.();
  }
  tick(previous);
  return () => cancelAnimationFrame(id);
}
