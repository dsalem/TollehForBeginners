import { Container, Graphics } from "pixi.js";
import { animate } from "./animate";
import { checkerPath, flightTimeline } from "./checkerPath";
import { dim } from "./theme";
import { drawCheckerStone } from "./boardArt";
import { opponent, type Flight, type Slot } from "./turnPlayback";
import type { PlayerColor } from "./boardAdapter";
import type { PieceStyle } from "./tableSettings";

export type Anchor = { x: number; y: number; radius: number; height?: number };
type Locate = (slot: Slot, player: PlayerColor) => Anchor;

function traveler(layer: Container, player: PlayerColor, from: Anchor, to: Anchor, style: PieceStyle) {
  const disc = new Container();
  const glow = new Graphics()
    .circle(0, 0, 34)
    .fill({ color: 0xffca44, alpha: 0.26 })
    .circle(0, 0, 32)
    .stroke({ color: 0xffde83, width: 3 });
  disc.addChild(glow);
  drawCheckerStone(disc, 0, 0, 30, player, style);
  layer.addChild(disc);
  const path = checkerPath(from, to, dim.HEIGHT / 2);
  return (t: number) => {
    const { x, y, ease, lift } = path(t);
    disc.position.set(x, y);
    const size = ((from.radius + (to.radius - from.radius) * ease) / 30) * (1 + 0.18 * lift);
    const tilt = to.height ? 1 - (1 - to.height / to.radius) * Math.max(0, (t - 0.72) / 0.28) : 1;
    disc.scale.set(size, size * tilt);
    glow.alpha = Math.min(1, lift * 3);
  };
}

export function playFlight(
  layer: Container,
  move: Flight,
  locate: Locate,
  render: () => void,
  done: () => void,
  fastForward: () => boolean,
  style: PieceStyle = "classic",
) {
  const from = locate(move.from, move.player);
  const to = locate(move.to, move.player);
  const other = opponent(move.player);
  const victim = move.hit && traveler(layer, other, to, locate(move.hit, other), style);
  const checker = traveler(layer, move.player, from, to, style);
  const timeline = flightTimeline(
    Math.hypot(to.x - from.x, to.y - from.y),
    !!move.hit,
    move.reverse,
  );
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const cancel = animate(
    reduced ? 150 : timeline.end + 120,
    (ms) => {
      const progress = timeline.sample(reduced ? timeline.end : ms);
      checker(progress.checker);
      victim?.(progress.victim);
      render();
    },
    done,
    () => (fastForward() ? 4 : 1),
  );
  return () => {
    cancel();
    layer.removeChildren().forEach((child) => child.destroy({ children: true }));
  };
}

// Legal moves can arrive during the roll and replace the dice layer. Always
// transform the current faces relative to their original landing positions.
export function tossDice(current: () => Container | null, render: () => void) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const duration = 390;
  let layer: Container | null = null;
  let faces: { face: Container; x: number; y: number; angle: number }[] = [];
  return animate(duration, (ms) => {
    if (layer !== current()) {
      layer = current();
      faces =
        layer?.children.map((face) => ({ face, x: face.x, y: face.y, angle: face.rotation })) ?? [];
    }
    const t = ms / duration;
    const remaining = (1 - t) ** 2;
    faces.forEach(({ face, x, y, angle }, i) => {
      const sign = i === 0 ? -1 : 1;
      face.rotation = angle + sign * 3.5 * remaining;
      face.x = x + sign * 56 * remaining;
      face.y = y - (1 - t) * Math.abs(Math.sin(t * Math.PI * 2)) * (i ? 62 : 42);
      face.scale.set(1 + Math.sin(t * Math.PI) * 0.17);
    });
    render();
  });
}
