"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  type FederatedPointerEvent,
  Application,
  Container,
  Graphics,
  Rectangle,
  Text,
  TextStyle,
} from "pixi.js";
import type {
  RendererBoardState,
  TurnMoveResponse,
  PlayerColor,
  SingleCheckerMovePayload,
} from "../lib/boardAdapter";
import { palette, alpha, stroke, dim, typography } from "../lib/theme";
import { defaults, pieces, type Preferences, type PieceStyle } from "../lib/tableSettings";
import RollButton from "./RollButton";
import TurnActionButton from "./TurnActionButton";
import type { Flight, Slot } from "../lib/turnPlayback";
import { playFlight, tossDice, type Anchor } from "../lib/boardMotion";
import {
  boardMaterials,
  drawCheckerStone,
  drawDieFace,
} from "../lib/boardArt";

type BoardAction = "roll" | "done" | "pass" | "undo" | "hint" | "menu";

type Props = {
  settings?: Preferences;
  notice?: ReactNode;
  board: RendererBoardState | null;
  pipCounts: Record<PlayerColor, number> | null;
  canSwapDice: boolean;
  canRoll: boolean;
  canSubmit: boolean;
  canUndo: boolean;
  cube?: ReactNode;
  canAnalyze: boolean;
  submitLabel: "DONE" | "PASS";
  draggableMoves: SingleCheckerMovePayload[] | null;
  mover: PlayerColor;
  onDropMove: (move: SingleCheckerMovePayload) => void;
  onPointClick: (point: number) => void;
  onBarClick: () => void;
  onBearOffClick: () => void;
  onSwapDice: () => void;
  onAction: (action: BoardAction) => void;
  onDiceReport: () => void;
  bestArrows?: TurnMoveResponse | null;
  arrowsVisible?: boolean;
  flight: Flight | null;
  fastForward: boolean;
  onLand: () => void;
  rollId: string | null;
  rolling: boolean;
  /** In a completed match the rail shows the historical turn and dice. */
  reviewTurnNumber?: number;
  reviewGameNumber?: number;
  /** When true, render the board from BLACK's perspective (home at bottom). */
  flipBoard?: boolean;
  /** When true, the dice are the "roll for first move" pair — show one on
   *  each side of the bar (each player's rolled die). After the opening
   *  player makes their first move, isOpeningRoll goes back to false and
   *  dice render in the centre as normal. */
  isOpeningRoll?: boolean;
  /** Live score chip in the rail. */
  scoreWhite?: number;
  scoreBlack?: number;
  matchLength?: number;
  /** Online lobby join code; renders as a chip in the rail when set. */
  joinCode?: string | null;
};

type PointGeometry = {
  number: number;
  x: number;
  y: number;
  w: number;
  h: number;
  orientation: "up" | "down";
  colorAlt: boolean;
};

const WIDTH = dim.WIDTH;
const HEIGHT = dim.HEIGHT;
const FRAME = dim.FRAME;
const RAIL = dim.RAIL;
const SIDE = dim.SIDE;
const BAR = dim.BAR;
const GAP = dim.GAP;
const BOARD_X = FRAME + RAIL;
const BOARD_Y = FRAME;
const BOARD_W = WIDTH - FRAME * 2 - RAIL - SIDE - 18;
const BOARD_H = HEIGHT - FRAME * 2;
const HALF_W = (BOARD_W - BAR - GAP * 2) / 2;
const POINT_W = HALF_W / 6;
const ROW_H = (BOARD_H - 22) / 2;
const BAR_X = BOARD_X + HALF_W + GAP;
const SIDE_X = BOARD_X + BOARD_W + 18;

const ARROW_GOLD = 0xf2c94c;
const ARROW_GOLD_EDGE = 0x7c5a00;
const ARROW_GOLD_GLOW = 0xfff1b8;

const pointRowsWhite = {
  topLeft: [13, 14, 15, 16, 17, 18],
  topRight: [19, 20, 21, 22, 23, 24],
  bottomLeft: [12, 11, 10, 9, 8, 7],
  bottomRight: [6, 5, 4, 3, 2, 1],
};

// BLACK perspective: vertical flip so BLACK's home (19-24) is at bottom-right.
// Orientations stay the same per row position; only the point numbers swap.
const pointRowsBlack = {
  topLeft: [12, 11, 10, 9, 8, 7],
  topRight: [6, 5, 4, 3, 2, 1],
  bottomLeft: [13, 14, 15, 16, 17, 18],
  bottomRight: [19, 20, 21, 22, 23, 24],
};

function addText(
  parent: Container,
  text: string,
  x: number,
  y: number,
  size: number = typography.defaultSize,
  fill: number = palette.textInk,
  weight: "normal" | "bold" = typography.defaultWeight,
) {
  const label = new Text({
    text,
    style: new TextStyle({
      fill,
      fontFamily: typography.fontFamily,
      fontSize: size,
      fontWeight: weight,
    }),
  });
  label.x = x;
  label.y = y;
  parent.addChild(label);
  return label;
}

function drawRoundedRect(
  g: Graphics,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  fill: number,
  fillAlpha = 1,
  edgeColor: number = palette.frameInnerEdge,
) {
  g.roundRect(x, y, w, h, radius)
    .fill({ color: fill, alpha: fillAlpha })
    .stroke({ color: edgeColor, width: stroke.panelEdgeWidth, alpha: alpha.strokeDefault });
}

function pointGeometry(flipBoard: boolean): PointGeometry[] {
  const result: PointGeometry[] = [];
  const topY = BOARD_Y + 20;
  const bottomY = BOARD_Y + ROW_H + 22;
  const leftX = BOARD_X;
  const rightX = BOARD_X + HALF_W + BAR + GAP * 2;
  const rows = flipBoard ? pointRowsBlack : pointRowsWhite;

  const addRow = (points: number[], x: number, y: number, orientation: "up" | "down") => {
    points.forEach((number, index) => {
      result.push({
        number,
        x: x + index * POINT_W,
        y,
        w: POINT_W - 6,
        h: ROW_H - 18,
        orientation,
        colorAlt: (index % 2 === 0) !== (orientation === "up"),
      });
    });
  };

  addRow(rows.topLeft, leftX, topY, "down");
  addRow(rows.topRight, rightX, topY, "down");
  addRow(rows.bottomLeft, leftX, bottomY, "up");
  addRow(rows.bottomRight, rightX, bottomY, "up");
  return result;
}

// A moving piece and a resting piece must always use the same stack slot.
function slotAnchor(geos: PointGeometry[], slot: Slot, player: PlayerColor, flip: boolean): Anchor {
  const lower = (player === "WHITE") !== flip;
  const index = Math.min(5, slot.index);
  if (slot.location === "bar") {
    const radius = BAR / 2 - 2;
    return {
      x: BAR_X + BAR / 2,
      y: HEIGHT / 2 + (lower ? 1 : -1) * (radius + 9 + index * 31),
      radius,
    };
  }
  if (slot.location === "off") {
    const bottom = BOARD_Y + (lower ? ROW_H + 20 : 0) + ROW_H - 10;
    return {
      x: SIDE_X + (SIDE - 16) / 2,
      y: bottom - 10 - slot.index * 9,
      radius: (SIDE - 16) * 0.39,
      height: 4,
    };
  }
  const g = geos.find((p) => p.number === slot.location)!;
  const radius = 30;
  const inset = radius + 5 + index * 43;
  return { x: g.x + g.w / 2, y: g.y + (g.orientation === "down" ? inset : g.h - inset), radius };
}

// Tap and drag share the same checker. Only capture the release once
// the pointer moves beyond tap slop. Dropping elsewhere cancels the move.
function enableDrag(
  root: Container,
  layer: Container,
  tops: Map<number | "bar", Container>,
  geos: PointGeometry[],
  moves: SingleCheckerMovePayload[] | null,
  mover: PlayerColor,
  drop: Props["onDropMove"],
  render: () => void,
  style: PieceStyle,
) {
  if (!moves?.length) return () => {};
  root.eventMode = "static";
  root.hitArea = new Rectangle(0, 0, WIDTH, HEIGHT);
  type Target = { area: Rectangle; move: SingleCheckerMovePayload };
  let drag: {
    id: number;
    x: number;
    y: number;
    source: Container;
    targets: Target[];
    piece?: Container;
  } | null = null;
  const finish = () => {
    if (!drag) return;
    drag.source.visible = true;
    layer.removeChildren().forEach((child) => child.destroy({ children: true }));
    drag = null;
    render();
  };
  root.on("pointerupoutside", finish);
  root.on("pointercancel", finish);
  root.on("pointerupcapture", (e: FederatedPointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.piece) {
      drag = null;
      return;
    }
    e.stopPropagation();
    const target = drag.targets.find((t) => t.area.contains(e.global.x, e.global.y));
    finish();
    if (target) drop(target.move);
  });
  root.on("pointermove", (e: FederatedPointerEvent) => {
    if (!drag || drag.id !== e.pointerId) return;
    const { x, y } = e.global;
    if (!drag.piece) {
      if (Math.hypot(x - drag.x, y - drag.y) < 14) return;
      drag.source.visible = false;
      const glow = layer.addChild(new Graphics());
      for (const { area } of drag.targets) {
        glow
          .roundRect(area.x, area.y, area.width, area.height, 9)
          .fill({ color: 0xffc447, alpha: 0.32 })
          .stroke({ color: 0xffb622, width: 6 });
      }
      drag.piece = drawCheckerStone(layer, x, y, 35, mover, style);
    }
    drag.piece.position.set(x, y);
    render();
  });
  return (zone: Graphics, location: number | "bar") => {
    const valid = moves.filter((m) =>
      location === "bar" ? m.from_bar : m.from_point === location,
    );
    if (!valid.length) return;
    zone.cursor = "grab";
    zone.on("pointerdown", (e: FederatedPointerEvent) => {
      const source = tops.get(location);
      if (!source || drag || e.button !== 0) return;
      const targets = valid.map((move) => {
        const g = geos.find((p) => p.number === move.to_point);
        const area = g
          ? new Rectangle(g.x - 3, g.y, POINT_W, g.h)
          : new Rectangle(SIDE_X, BOARD_Y, SIDE - 16, BOARD_H);
        return { area, move };
      });
      drag = { source, targets, id: e.pointerId, x: e.global.x, y: e.global.y };
    });
  };
}

function dieRotation(value: number): number {
  return ((value % 5) - 2) * 0.045;
}

type LocCoord = { x: number; y: number };

function pointAnchor(geos: PointGeometry[], pointNumber: number): LocCoord | null {
  const g = geos.find((p) => p.number === pointNumber);
  if (!g) return null;
  const cx = g.x + g.w / 2;
  const cy = g.orientation === "down" ? g.y + 30 : g.y + g.h - 30;
  return { x: cx, y: cy };
}

function barAnchor(player: PlayerColor, flipBoard: boolean): LocCoord {
  const cx = BAR_X + BAR / 2;
  // WHITE perspective: WHITE on the lower half (their home is bottom-right),
  // BLACK on the upper half. Flip swaps which side each player occupies.
  const whiteAtLowerHalf = !flipBoard;
  const isLower = (player === "WHITE") === whiteAtLowerHalf;
  const cy = isLower ? BOARD_Y + BOARD_H * 0.62 : BOARD_Y + BOARD_H * 0.38;
  return { x: cx, y: cy };
}

function borneOffAnchor(player: PlayerColor, flipBoard: boolean): LocCoord {
  const cx = SIDE_X + (SIDE - 16) / 2;
  // WHITE perspective: WHITE bears off into the bottom tray (their home),
  // BLACK into the top tray. Flip swaps the two trays' owners.
  const whiteInBottom = !flipBoard;
  const isBottom = (player === "WHITE") === whiteInBottom;
  const cy = isBottom ? BOARD_Y + ROW_H + 20 + (ROW_H - 10) / 2 : BOARD_Y + (ROW_H - 10) / 2;
  return { x: cx, y: cy };
}

function moveAnchors(
  geos: PointGeometry[],
  move: {
    from_point: number | null;
    to_point: number | null;
    from_bar: boolean;
    to_borne_off: boolean;
  },
  player: PlayerColor,
  flipBoard: boolean,
): { from: LocCoord; to: LocCoord } | null {
  const from = move.from_bar
    ? barAnchor(player, flipBoard)
    : move.from_point !== null
      ? pointAnchor(geos, move.from_point)
      : null;
  const to = move.to_borne_off
    ? borneOffAnchor(player, flipBoard)
    : move.to_point !== null
      ? pointAnchor(geos, move.to_point)
      : null;
  if (!from || !to) return null;
  return { from, to };
}

function drawArrow(
  parent: Container,
  from: LocCoord,
  to: LocCoord,
  index: number,
  total: number,
): void {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;
  const curveSign = (index % 2 === 0 ? -1 : 1) * (total > 1 ? 1 : 0.6);
  const lift = Math.min(120, dist * 0.25) * (total > 1 ? 1 : 0.85);
  const px = -dy / dist;
  const py = dx / dist;
  const cx = (from.x + to.x) / 2 + px * lift * curveSign;
  const cy = (from.y + to.y) / 2 + py * lift * curveSign;

  const glow = new Graphics();
  glow
    .moveTo(from.x, from.y)
    .quadraticCurveTo(cx, cy, to.x, to.y)
    .stroke({ color: ARROW_GOLD_GLOW, width: 12, alpha: 0.35 });
  parent.addChild(glow);

  const shaft = new Graphics();
  shaft
    .moveTo(from.x, from.y)
    .quadraticCurveTo(cx, cy, to.x, to.y)
    .stroke({ color: ARROW_GOLD, width: 6, alpha: 0.95 });
  parent.addChild(shaft);

  const edge = new Graphics();
  edge
    .moveTo(from.x, from.y)
    .quadraticCurveTo(cx, cy, to.x, to.y)
    .stroke({ color: ARROW_GOLD_EDGE, width: 2, alpha: 0.65 });
  parent.addChild(edge);

  const tdx = to.x - cx;
  const tdy = to.y - cy;
  const tlen = Math.hypot(tdx, tdy) || 1;
  const ux = tdx / tlen;
  const uy = tdy / tlen;
  const headLen = 18;
  const headWidth = 12;
  const baseX = to.x - ux * headLen;
  const baseY = to.y - uy * headLen;
  const leftX = baseX + -uy * headWidth;
  const leftY = baseY + ux * headWidth;
  const rightX = baseX - -uy * headWidth;
  const rightY = baseY - ux * headWidth;
  const head = new Graphics();
  head
    .poly([to.x, to.y, leftX, leftY, rightX, rightY])
    .fill({ color: ARROW_GOLD, alpha: 0.98 })
    .stroke({ color: ARROW_GOLD_EDGE, width: 1.5, alpha: 0.85 });
  parent.addChild(head);

  const dot = new Graphics();
  dot
    .circle(from.x, from.y, 5)
    .fill({ color: ARROW_GOLD, alpha: 0.95 })
    .stroke({ color: ARROW_GOLD_EDGE, width: 1.5, alpha: 0.85 });
  parent.addChild(dot);

  const label = new Text({
    text: String(index + 1),
    style: new TextStyle({
      fill: 0x2a1a08,
      fontFamily: typography.fontFamily,
      fontSize: 12,
      fontWeight: "bold",
    }),
  });
  label.x = from.x + 7;
  label.y = from.y - 7;
  parent.addChild(label);
}

export default function BackgammonPixiBoard({
  settings = defaults,
  notice,
  board,
  pipCounts,
  canSwapDice,
  canRoll,
  canSubmit,
  canUndo,
  cube,
  canAnalyze,
  submitLabel,
  draggableMoves,
  mover,
  onDropMove,
  onPointClick,
  onBarClick,
  onBearOffClick,
  onSwapDice,
  onAction,
  onDiceReport,
  bestArrows = null,
  arrowsVisible = true,
  flight,
  fastForward,
  onLand,
  rollId,
  rolling,
  reviewTurnNumber,
  reviewGameNumber,
  flipBoard = false,
  isOpeningRoll = false,
  scoreWhite,
  scoreBlack,
  matchLength,
  joinCode,
}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [ready, setReady] = useState(false);
  const appRef = useRef<Application | null>(null);
  const rootRef = useRef<Container | null>(null);
  const overlayRef = useRef<Container | null>(null);
  const replayRef = useRef<Container | null>(null);
  const diceRef = useRef<Container | null>(null);
  // A second tap can change the speed without restarting the current arc.
  const playbackRef = useRef({ onLand, fastForward });
  useLayoutEffect(() => {
    playbackRef.current = { onLand, fastForward };
  });
  const geometries = useMemo(() => pointGeometry(flipBoard), [flipBoard]);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const fullscreenTarget = useCallback((): HTMLElement | null => {
    return (shellRef.current?.closest(".board-shell") as HTMLElement | null) ?? shellRef.current;
  }, []);

  const enterFullscreen = useCallback(() => {
    const target = fullscreenTarget();
    if (!target) return;
    target.classList.add("board-shell-fullscreen");
    document.body.classList.add("body-fullscreen-board");
    setIsFullscreen(true);
    const req =
      target.requestFullscreen ??
      (target as unknown as { webkitRequestFullscreen?: () => Promise<void> })
        .webkitRequestFullscreen;
    if (typeof req === "function") {
      try {
        const result = req.call(target);
        if (result && typeof (result as Promise<void>).catch === "function") {
          (result as Promise<void>).catch(() => {
            // Fall back to CSS-only fullscreen — class is already applied.
          });
        }
      } catch {
        // Browser refused (e.g. iOS Safari on iPhone); CSS fallback still works.
      }
    }
  }, [fullscreenTarget]);

  const exitFullscreen = useCallback(() => {
    const target = fullscreenTarget();
    target?.classList.remove("board-shell-fullscreen");
    document.body.classList.remove("body-fullscreen-board");
    setIsFullscreen(false);
    const doc = document as Document & {
      webkitFullscreenElement?: Element;
      webkitExitFullscreen?: () => Promise<void>;
    };
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      const exit = document.exitFullscreen ?? doc.webkitExitFullscreen;
      try {
        const result = exit?.call(document);
        if (result && typeof (result as Promise<void>).catch === "function") {
          (result as Promise<void>).catch(() => {});
        }
      } catch {
        // ignore
      }
    }
  }, [fullscreenTarget]);

  const toggleFullscreen = useCallback(() => {
    if (isFullscreen) exitFullscreen();
    else enterFullscreen();
  }, [isFullscreen, enterFullscreen, exitFullscreen]);

  useEffect(() => {
    const handler = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element };
      const native = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
      if (!native && isFullscreen) {
        // User pressed Esc out of native fullscreen — drop the CSS class too.
        const target = fullscreenTarget();
        target?.classList.remove("board-shell-fullscreen");
        document.body.classList.remove("body-fullscreen-board");
        setIsFullscreen(false);
      }
    };
    document.addEventListener("fullscreenchange", handler);
    document.addEventListener("webkitfullscreenchange", handler);
    return () => {
      document.removeEventListener("fullscreenchange", handler);
      document.removeEventListener("webkitfullscreenchange", handler);
    };
  }, [isFullscreen, fullscreenTarget]);

  useEffect(() => {
    return () => {
      // Component unmount: make sure we don't leave the page in fullscreen mode.
      const target = fullscreenTarget();
      target?.classList.remove("board-shell-fullscreen");
      document.body.classList.remove("body-fullscreen-board");
    };
  }, [fullscreenTarget]);

  useEffect(() => {
    let destroyed = false;
    let initialized = false;
    const app = new Application();
    appRef.current = app;

    void app
      .init({
        width: WIDTH,
        height: HEIGHT,
        antialias: true,
        backgroundAlpha: 0,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
        autoDensity: true,
        autoStart: false,
      })
      .then(() => {
        initialized = true;
        if (destroyed || !hostRef.current) {
          try {
            app.destroy();
          } catch {
            // Pixi can race React dev remount cleanup while init is settling.
          }
          return;
        }
        app.canvas.className = "pixi-board-canvas";
        hostRef.current.appendChild(app.canvas);
        const root = new Container();
        const overlay = new Container();
        const replay = new Container();
        overlay.eventMode = replay.eventMode = "none";
        app.stage.addChild(root);
        app.stage.addChild(overlay);
        app.stage.addChild(replay);
        rootRef.current = root;
        overlayRef.current = overlay;
        replayRef.current = replay;
        setReady(true);
      });

    return () => {
      destroyed = true;
      if (initialized && appRef.current) {
        try {
          appRef.current.destroy();
        } catch {
          // Ignore teardown races during Next.js fast refresh/remounts.
        }
      }
      appRef.current = null;
      rootRef.current = null;
      overlayRef.current = null;
      replayRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (ready) draw();
  }, [
    ready,
    settings,
    board,
    draggableMoves,
    mover,
    canSwapDice,
    canUndo,
    canAnalyze,
    bestArrows,
    arrowsVisible,
    reviewTurnNumber,
    reviewGameNumber,
    flipBoard,
    isOpeningRoll,
    scoreWhite,
    scoreBlack,
    matchLength,
    joinCode,
  ]);

  useLayoutEffect(() => {
    const app = appRef.current;
    const layer = replayRef.current;
    if (!ready || !app || !layer || !flight) return;
    return playFlight(
      layer,
      flight,
      (slot, owner) => slotAnchor(geometries, slot, owner, flipBoard),
      () => app.render(),
      () => playbackRef.current.onLand(),
      () => playbackRef.current.fastForward,
      settings.pieces,
    );
  }, [ready, flight, geometries, flipBoard, settings.pieces]);

  useLayoutEffect(() => {
    const app = appRef.current;
    if (!ready || !app || !rollId) return;
    return tossDice(
      () => diceRef.current,
      () => app.render(),
    );
  }, [ready, rollId]);

  const drawAction = (
    root: Container,
    label: string,
    x: number,
    y: number,
    enabled: boolean,
    action: BoardAction,
    fill: number = palette.btnDefault,
  ) => {
    const button = new Graphics();
    button
      .roundRect(x, y, 72, 46, 8)
      .fill({ color: fill, alpha: enabled ? 1 : alpha.buttonDisabled })
      .stroke({
        color: palette.btnDefaultEdge,
        width: stroke.buttonWidth,
        alpha: alpha.strokeButton,
      });
    button.eventMode = enabled ? "static" : "none";
    button.cursor = enabled ? "pointer" : "default";
    button.hitArea = new Rectangle(x, y, 72, 46);
    if (enabled) {
      button.on("pointerup", () => onAction(action));
    }
    root.addChild(button);
    addText(root, label, x + 36, y + 23, 14, palette.textOnRail).anchor.set(0.5);
  };

  const drawArrowOverlay = () => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    overlay.removeChildren().forEach((child) => child.destroy({ children: true }));
    if (!bestArrows || !arrowsVisible) return;
    const moves = bestArrows.moves;
    const total = moves.length;
    moves.forEach((move, i) => {
      const anchors = moveAnchors(geometries, move, bestArrows.player, flipBoard);
      if (!anchors) return;
      drawArrow(overlay, anchors.from, anchors.to, i, total);
    });
  };

  const draw = () => {
    const app = appRef.current;
    const base = rootRef.current;
    if (!app || !base) {
      return;
    }

    base.removeChildren().forEach((child) => child.destroy({ children: true }));
    const root = base.addChild(new Container());
    const tops = new Map<number | "bar", Container>();
    const dragLayer = new Container();
    dragLayer.eventMode = "none";
    const bindDrag = enableDrag(
      root,
      dragLayer,
      tops,
      geometries,
      draggableMoves,
      mover,
      onDropMove,
      () => app.render(),
      settings.pieces,
    );

    const { woodGrad, feltGrad, barGrad, triDarkGrad, triLightGrad, tray } = boardMaterials[settings.table];
    const bg = new Graphics();
    bg.rect(0, 0, WIDTH, HEIGHT).fill(woodGrad);
    // Fine walnut grain and a double brass inlay around the case.
    for (let i = 0; i < 120; i++) {
      const y = i * 6;
      bg.moveTo(0, y)
        .bezierCurveTo(470, y + Math.sin(i) * 14, 790, y - 8, WIDTH, y + 2)
        .stroke({ color: i % 3 ? 0x2e0e00 : 0xffbf74, alpha: 0.14, width: 1 + (i % 3) });
    }
    for (const inset of [9, 14]) {
      bg.roundRect(inset, inset, WIDTH - 2 * inset, HEIGHT - 2 * inset, 10).stroke({
        color: palette.frameInlay,
        width: inset === 9 ? 2.5 : 1,
        alpha: 0.86,
      });
    }
    root.addChild(bg);

    const felt = new Graphics();
    felt
      .rect(BOARD_X, BOARD_Y, BOARD_W, BOARD_H)
      .fill(feltGrad)
      .stroke({ color: palette.frameInnerEdge, width: stroke.feltEdgeWidth });
    felt
      .rect(BOARD_X - 4, BOARD_Y - 4, BOARD_W + 8, BOARD_H + 8)
      .stroke({ color: palette.frameInlay, width: stroke.inlay, alpha: 0.85 });
    root.addChild(felt);

    const rail = new Graphics();
    rail
      .rect(FRAME, FRAME, RAIL - 12, BOARD_H)
      .fill(woodGrad)
      .stroke({ color: palette.railEdge, width: stroke.railEdgeWidth });
    root.addChild(rail);
    if (reviewTurnNumber || reviewGameNumber) {
      drawAction(root, "BACK", FRAME + 4, FRAME + 18, true, "menu", palette.btnMenu);
      addText(root, reviewGameNumber ? "GAME" : "TURN", FRAME + 40, FRAME + 101, 15, palette.textOnRail).anchor.set(0.5);
      addText(root, String(reviewGameNumber ?? reviewTurnNumber), FRAME + 40, FRAME + 133, 28, palette.textOnRail).anchor.set(0.5);
    } else {
      drawAction(root, "MENU", FRAME + 10, FRAME + 18, true, "menu", palette.btnMenu);
      drawAction(root, "UNDO", FRAME + 10, FRAME + 76, canUndo, "undo", palette.btnUndoLeft);
      drawAction(root, "HINT", FRAME + 10, FRAME + 134, canAnalyze, "hint", palette.btnHint);
    }

    if (!reviewTurnNumber && typeof scoreWhite === "number" && typeof scoreBlack === "number") {
      const chipX = FRAME + 6;
      const chipY = FRAME + 200;
      const chipW = RAIL - 24;
      const chipH = 80;
      const chip = new Graphics();
      chip
        .roundRect(chipX, chipY, chipW, chipH, 8)
        .fill({ color: 0x1c0e04, alpha: 0.55 })
        .stroke({ color: palette.frameInlay, width: 1.5, alpha: 0.85 });
      root.addChild(chip);
      addText(root, "MATCH", chipX + 14, chipY + 6, 11, palette.textOnRail);
      addText(root, `W ${scoreWhite}`, chipX + 10, chipY + 24, 14, palette.textOnRail);
      addText(root, `B ${scoreBlack}`, chipX + 10, chipY + 44, 14, palette.textOnRail);
      if (typeof matchLength === "number" && matchLength > 0) {
        addText(root, `to ${matchLength}`, chipX + 10, chipY + 62, 11, palette.textOnRail);
      }
    }

    // Online lobby join code — always-visible so the host can read off the
    // code without going back to the share screen.
    if (joinCode && joinCode.length > 0) {
      const codeX = FRAME + 6;
      const codeY = FRAME + 296;
      const codeW = RAIL - 24;
      const codeH = 60;
      const codeChip = new Graphics();
      codeChip
        .roundRect(codeX, codeY, codeW, codeH, 8)
        .fill({ color: palette.triangleLightBottom, alpha: 0.95 })
        .stroke({ color: palette.frameInlay, width: 1.5, alpha: 0.95 });
      root.addChild(codeChip);
      addText(root, "CODE", codeX + 16, codeY + 6, 11, palette.textOnRail);
      const code = addText(root, joinCode, codeX + codeW / 2, codeY + 25, 15, palette.textOnRail);
      code.anchor.x = 0.5;
      code.scale.set(Math.min(1, (codeW - 6) / code.width));
    }

    const sideX = SIDE_X;
    const trayWidth = SIDE - 16;
    const side = new Graphics();
    drawRoundedRect(
      side,
      sideX,
      BOARD_Y,
      trayWidth,
      ROW_H - 10,
      10,
      tray,
      1,
      palette.trayTopEdge,
    );
    drawRoundedRect(
      side,
      sideX,
      BOARD_Y + ROW_H + 20,
      trayWidth,
      ROW_H - 10,
      10,
      settings.table === "walnut" ? palette.trayBottomFill : tray,
      1,
      palette.trayBottomEdge,
    );
    side.eventMode = "static";
    side.cursor = "pointer";
    side.hitArea = new Rectangle(sideX, BOARD_Y, trayWidth, BOARD_H);
    side.on("pointerup", onBearOffClick);
    root.addChild(side);

    // Visible bear-off stacks. Borne-off checkers are drawn as flat horizontal
    // discs (lying on their side, like coins on edge) stacked from the
    // bottom of the tray upward. Matches real-life bearoff trays and the
    // Lord-of-the-Board / Backgammon NJ visual.
    const trayDiscH = 8;
    const trayCx = sideX + trayWidth / 2;
    const drawBearOffStack = (player: PlayerColor, count: number, trayTop: number) => {
      // Keep the off count just above the tallest possible stack, below the pips.
      addText(root, `${count} off`, trayCx, trayTop + 149, 17, palette.textOnTray).anchor.set(0.5);
      if (count <= 0) return;
      const isWhite = player === "WHITE";
      const fillColor = parseInt(pieces[settings.pieces][player].slice(1), 16);
      const topColor = isWhite ? palette.whiteFaceTop : palette.blackFaceTop;
      const edgeColor = isWhite ? palette.whiteEdge : palette.blackEdge;
      for (let i = 0; i < count; i += 1) {
        const { y: cy, radius } = slotAnchor(
          geometries,
          { location: "off", index: i },
          player,
          flipBoard,
        );
        const disc = new Graphics();
        // Body of the disc — a thin ellipse with the player's mid colour.
        disc
          .ellipse(trayCx, cy, radius, trayDiscH / 2)
          .fill(fillColor)
          .stroke({ color: edgeColor, width: 1, alpha: 0.95 });
        // Highlight strip across the top to imply a 3D rim, so a stack of
        // 15 reads as separate discs rather than a single solid block.
        disc
          .ellipse(trayCx, cy - trayDiscH * 0.18, radius * 0.84, trayDiscH * 0.18)
          .fill({ color: topColor, alpha: 0.7 });
        root.addChild(disc);
      }
    };
    const whiteInBottomTray = !flipBoard;
    const topTrayY = BOARD_Y;
    const bottomTrayY = BOARD_Y + ROW_H + 20;
    const whiteTrayY = whiteInBottomTray ? bottomTrayY : topTrayY;
    const blackTrayY = whiteInBottomTray ? topTrayY : bottomTrayY;
    drawBearOffStack("WHITE", board?.borneOff.WHITE ?? 0, whiteTrayY);
    drawBearOffStack("BLACK", board?.borneOff.BLACK ?? 0, blackTrayY);

    const barX = BAR_X;
    const bar = new Graphics();
    bar
      .roundRect(barX, BOARD_Y + 22, BAR, BOARD_H - 44, 10)
      .fill(barGrad)
      .stroke({
        color: board?.legalBar ? palette.barEdgeLegal : palette.barEdgeIdle,
        width: board?.legalBar ? stroke.barLegal : stroke.barIdle,
      });
    bar.eventMode = board?.legalBar || board?.selectedBar ? "static" : "none";
    bar.cursor = board?.legalBar ? "pointer" : "default";
    bar.hitArea = new Rectangle(barX, BOARD_Y + 22, BAR, BOARD_H - 44);
    bindDrag(bar, "bar");
    bar.on("pointerup", onBarClick);
    if (board?.selectedBar) {
      bar
        .roundRect(barX + 4, BOARD_Y + 26, BAR - 8, BOARD_H - 52, 8)
        .stroke({ color: palette.barSelected, width: 3, alpha: 0.85 });
    }
    root.addChild(bar);

    const drawStack = (location: number | "bar", player: PlayerColor, count: number) => {
      const visible = Math.min(count, 6);
      for (let index = 0; index < visible; index++) {
        const { x, y, radius } = slotAnchor(geometries, { location, index }, player, flipBoard);
        const stone = drawCheckerStone(root, x, y, radius, player, settings.pieces);
        if (player === mover) tops.set(location, stone);
        if (index === visible - 1 && count > visible) {
          root.addChild(
            new Graphics().circle(x, y, 15).fill(0x193835).stroke({ color: 0xffda8c, width: 2 }),
          );
          addText(root, String(count), x, y, 18, 0xffffff).anchor.set(0.5);
        }
      }
    };
    drawStack("bar", "WHITE", board?.bar.WHITE ?? 0);
    drawStack("bar", "BLACK", board?.bar.BLACK ?? 0);

    for (const geometry of geometries) {
      const pointState = board?.points[geometry.number - 1];
      const point = new Graphics();
      // Always interactive: lets the parent handler decide legality and
      // surface a visible error for illegal taps (otherwise silent failures
      // when legal-moves haven't loaded look like "tap does nothing").
      point.eventMode = "static";
      const isLegalPoint = Boolean(
        pointState &&
        (board?.legalSources.has(geometry.number) ||
          board?.legalDestinations.has(geometry.number) ||
          board?.selectedPoint === geometry.number),
      );
      point.cursor = isLegalPoint ? "pointer" : "default";
      point.hitArea = new Rectangle(geometry.x, geometry.y, geometry.w, geometry.h);
      bindDrag(point, geometry.number);
      point.on("pointerup", () => onPointClick(geometry.number));
      root.addChild(point);

      const triangle = new Graphics();
      const grad = geometry.colorAlt ? triDarkGrad : triLightGrad;
      if (geometry.orientation === "down") {
        triangle.poly([
          geometry.x + 4,
          geometry.y,
          geometry.x + geometry.w - 4,
          geometry.y,
          geometry.x + geometry.w / 2,
          geometry.y + geometry.h - 26,
        ]);
      } else {
        triangle.poly([
          geometry.x + geometry.w / 2,
          geometry.y + 26,
          geometry.x + 4,
          geometry.y + geometry.h,
          geometry.x + geometry.w - 4,
          geometry.y + geometry.h,
        ]);
      }
      triangle.fill(grad).stroke({ color: 0x69371e, width: 1.5, alpha: 0.72, join: "round" });
      root.addChild(triangle);

      const isLegal =
        board?.legalSources.has(geometry.number) || board?.legalDestinations.has(geometry.number);
      const isSelected = board?.selectedPoint === geometry.number;
      if (isLegal || isSelected) {
        const glow = new Graphics();
        glow.roundRect(geometry.x, geometry.y, geometry.w, geometry.h, 8).stroke({
          color: isSelected ? palette.glowSelected : palette.glowLegal,
          width: isSelected ? stroke.glowSelected : stroke.glowLegal,
          alpha: alpha.glow,
        });
        root.addChild(glow);
      }

      if (arrowsVisible && board) {
        // Place both rows' markers near the tips, clear of the checker stacks.
        const { number, x, y, w, h, orientation } = geometry;
        const best = board.bestSources.has(number) || board.bestDestinations.has(number);
        const yours = board.yourSources.has(number) || board.yourDestinations.has(number);
        const markX = x + w / 2;
        const markY = y + (orientation === "down" ? h - 14 : 14);
        const offset = best && yours ? 10 : 0;
        if (best) {
          root.addChild(
            new Graphics()
              .circle(markX - offset, markY, 7)
              .fill(palette.bestMarkFill)
              .stroke({ color: palette.bestMarkEdge, width: 1 }),
          );
        }
        if (yours) {
          root.addChild(
            new Graphics()
              .circle(markX + offset, markY, 7)
              .fill(palette.yourMarkFill)
              .stroke({ color: palette.yourMarkEdge, width: 1 }),
          );
        }
      }

      const label = addText(
        root,
        String(geometry.number),
        geometry.x + geometry.w / 2,
        geometry.orientation === "down" ? BOARD_Y + 10 : BOARD_Y + BOARD_H - 9,
        17,
        palette.textInk,
      );
      label.anchor.set(0.5);

      if (pointState?.owner && pointState.count > 0) {
        drawStack(geometry.number, pointState.owner, pointState.count);
      }
    }

    diceRef.current = null;
    if (board?.dice) {
      const dice = new Container();
      diceRef.current = dice;
      root.addChild(dice);
      const sz = 52;
      const dy = BOARD_Y + BOARD_H / 2 - sz / 2;
      const d1 = board.dice.die_1;
      const d2 = board.dice.die_2;
      if (reviewTurnNumber) {
        // Keep the point markers and checker paths clear during comparisons.
        const x = FRAME + 40 - sz / 2;
        drawDieFace(dice, x, FRAME + 170, sz, d1, false, 0);
        drawDieFace(dice, x, FRAME + 234, sz, d2, false, 0);
      } else if (isOpeningRoll) {
        // One die on each half of the board, centered horizontally — each
        // player can see their own roll on their side. Per-half dice center:
        // left half between rail and bar, right half between bar and tray.
        const leftCx = BOARD_X + HALF_W / 2;
        const rightCx = BOARD_X + HALF_W + BAR + GAP * 2 + HALF_W / 2;
        drawDieFace(
          dice,
          leftCx - sz / 2,
          dy,
          sz,
          d1,
          board.activeDie === d1,
          dieRotation(d1),
          canSwapDice ? onSwapDice : undefined,
        );
        drawDieFace(
          dice,
          rightCx - sz / 2,
          dy,
          sz,
          d2,
          board.activeDie === d2,
          dieRotation(d2 + 1),
          canSwapDice ? onSwapDice : undefined,
        );
      } else {
        const dx = BOARD_X + HALF_W / 2 - sz - 8;
        drawDieFace(
          dice,
          dx,
          dy,
          sz,
          d1,
          board.activeDie === d1,
          dieRotation(d1),
          canSwapDice ? onSwapDice : undefined,
        );
        drawDieFace(
          dice,
          dx + sz + 16,
          dy,
          sz,
          d2,
          board.activeDie === d2,
          dieRotation(d2 + 1),
          canSwapDice ? onSwapDice : undefined,
        );
      }
    }

    // Pixi lets passive children inherit an interactive parent's hit test.
    // Route presses through the stone, point art and labels to the actual
    // zone underneath them. Dice have their own interactive children.
    for (const child of root.children) {
      if (child.eventMode !== "static" && child !== diceRef.current) child.eventMode = "none";
    }
    root.addChild(dragLayer);
    drawArrowOverlay();
    app.render();
  };

  return (
    <div ref={shellRef} className="pixi-board-shell">
      <div ref={hostRef} className="pixi-board-host" />
      {pipCounts && (["BLACK", "WHITE"] as const).map((color) => {
        const lower = (color === "WHITE") !== flipBoard;
        const count = pipCounts[color];
        return (
          <div
            key={color}
            className={`tray-pips ${lower ? "lower" : "upper"}`}
            data-player={color}
            role="img"
            aria-label={`${color === "WHITE" ? "White" : "Black"} · ${count} ${count === 1 ? "pip" : "pips"} remaining`}
          >
            <span>{count === 1 ? "Pip" : "Pips"}</span>
            <b>{count}</b>
          </div>
        );
      })}
      {cube}
      {notice}
      <button
        type="button"
        className="rail-dice-report"
        onClick={onDiceReport}
        title="Dice report"
        aria-label="Open dice report"
      >
        <svg width="20" height="16" viewBox="0 0 20 16" fill="currentColor" aria-hidden>
          <rect x="1" y="8" width="4" height="8" rx="1" />
          <rect x="8" y="1" width="4" height="15" rx="1" />
          <rect x="15" y="5" width="4" height="11" rx="1" />
        </svg>
        Dice
      </button>
      {(canRoll || rolling) && (
        <RollButton onBoard rolling={rolling} disabled={!canRoll} onRoll={() => onAction("roll")} />
      )}
      {/* Undo keeps its own slot even on the last move. */}
      {(canUndo || canSubmit) && (
        <div className="board-turn-actions" role="group" aria-label="Board turn actions">
          {canSubmit && (
            <TurnActionButton onClick={() => onAction(submitLabel === "PASS" ? "pass" : "done")}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m4 12 5 5L20 6" />
              </svg>
              {submitLabel === "PASS" ? "Pass" : "Done"}
            </TurnActionButton>
          )}
          {canUndo && (
            <TurnActionButton className="board-undo" onClick={() => onAction("undo")}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 4 3 10l6 6M3 10h10c5 0 8 3 8 9" />
              </svg>
              Undo
            </TurnActionButton>
          )}
        </div>
      )}
      <button
        type="button"
        className="pixi-fullscreen-button"
        onClick={toggleFullscreen}
        aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
        title={isFullscreen ? "Exit fullscreen (Esc)" : "Fullscreen"}
      >
        {isFullscreen ? (
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        ) : (
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        )}
      </button>
    </div>
  );
}
