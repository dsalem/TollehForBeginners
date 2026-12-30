import { Container, FillGradient, Graphics, Rectangle, Sprite, Texture } from "pixi.js";
import { palette, stroke } from "./theme";
import type { PlayerColor } from "./boardAdapter";
import type { PieceStyle, TableStyle } from "./tableSettings";

// Local coordinates keep these fills independent of the size and position
// of the shape. Each material only needs a single gradient texture.
function material(colors: number[], horizontal = false) {
  return new FillGradient({
    type: "linear",
    start: { x: 0, y: 0 },
    end: horizontal ? { x: 1, y: 0 } : { x: 0, y: 1 },
    colorStops: colors.map((color, i) => ({ offset: i / (colors.length - 1), color })),
  });
}
export const woodGrad = material([0x945b35, 0x653820, 0x4e2818, 0x6b3a20, 0x391b11]);
export const feltGrad = material([0xe1c494, 0xffedc9, 0xf5e4c1, 0xffedc9, 0xdaba8b]);
export const barGrad = material([0x371a10, 0x895231, 0x61371f, 0x4b2816, 0x30150c], true);
export const triDarkGrad = material(
  [palette.triangleDarkBottom, 0xaa4635, palette.triangleDarkBottom],
  true,
);
export const triLightGrad = material(
  [palette.triangleLightBottom, 0x337968, palette.triangleLightBottom],
  true,
);
const dieFaceGrad = material([0xffffff, 0xfff8e6, 0xf2dbad]);
export const boardMaterials: Record<TableStyle, {
  woodGrad: FillGradient; feltGrad: FillGradient; barGrad: FillGradient;
  triDarkGrad: FillGradient; triLightGrad: FillGradient; tray: number;
}> = {
  walnut: { woodGrad, feltGrad, barGrad, triDarkGrad, triLightGrad, tray: palette.trayTopFill },
  coast: {
    woodGrad: material([0x506a77, 0x233a47, 0x1c303b, 0x426172, 0x192c36]),
    feltGrad: material([0xb6cfc8, 0xeaf6f5, 0xdef2ef, 0xeaf6f5, 0xb6cfc8]),
    barGrad: material([0x122f40, 0x51778a, 0x253e4b, 0x132a34], true),
    triDarkGrad: material([0x163851, 0x396f92, 0x19394f], true),
    triLightGrad: material([0x994e37, 0xe09a6c, 0x994e37], true),
    tray: 0x294b5d,
  },
  grove: {
    woodGrad: material([0x525937, 0x313d2c, 0x212e20, 0x3d4a32, 0x1c251b]),
    feltGrad: material([0xabbd9b, 0xd8e9c6, 0xd0e3c0, 0xd8e9c6, 0xabbd9b]),
    barGrad: material([0x1b2819, 0x596341, 0x384632, 0x162919], true),
    triDarkGrad: material([0x142f25, 0x31654c, 0x142f25], true),
    triLightGrad: material([0x8f511c, 0xca8d38, 0x8f511c], true),
    tray: 0x384631,
  },
};

// Bake the bevels and soft shadow once at high resolution, then reuse the
// same two sprites' textures on points, on the bar and during playback.
const stones = new Map<string, Texture>();
function stoneTexture(owner: PlayerColor, style: PieceStyle) {
  const key = style + owner;
  const cached = stones.get(key);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 288;
  const ctx = canvas.getContext("2d")!;
  ctx.translate(144, 144);
  const white = owner === "WHITE";
  function disc(y: number, r: number, colors: string[]) {
    const paint = ctx.createLinearGradient(-r * 0.45, y - r, r * 0.45, y + r);
    colors.forEach((c, i) => paint.addColorStop(i / (colors.length - 1), c));
    ctx.fillStyle = paint;
    ctx.beginPath();
    ctx.arc(0, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.shadowColor = "rgba(28,12,5,.55)";
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 8;
  disc(6, 101, white ? ["#b48c52", "#603916"] : ["#172539", "#020916"]);
  ctx.shadowColor = "transparent";
  disc(0, 100, white ? ["#fffcdf", "#ba8646", "#825324"] : ["#a2bdd7", "#314e70", "#000713"]);
  disc(-4, 95, white ? ["#ffffff", "#fff4d8", "#e8c586"] : ["#5f81a3", "#1b3857", "#060f21"]);
  disc(-4, 74, white ? ["#b48e4c", "#fffef1"] : ["#030b15", "#6284a7"]);
  disc(-4, 69, white ? ["#e7c993", "#fffae7", "#fff4d2"] : ["#0a192d", "#1d3856", "#102338"]);
  if (style !== "classic") {
    const colors = style === "ruby"
      ? white ? ["#e1d7d0", "#ffffff", "#eee9e4"] : ["#400c19", "#a12e45", "#741326"]
      : white ? ["#cb782a", "#ffe4a1", "#ffbc4d"] : ["#0b0b0d", "#393b42", "#17181b"];
    disc(-4, 98, [colors[1], colors[2], colors[0]]);
    disc(-4, 76, [colors[0], colors[1]]);
    disc(-4, 69, colors);
  }
  ctx.beginPath();
  ctx.arc(0, -4, 87, Math.PI * 1.09, Math.PI * 1.64);
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.strokeStyle = white ? "#ffffff" : "#c2e1ff99";
  ctx.stroke();
  const texture = Texture.from(canvas);
  stones.set(key, texture);
  return texture;
}

export function drawCheckerStone(
  parent: Container,
  x: number,
  y: number,
  radius: number,
  owner: PlayerColor,
  style: PieceStyle = "classic",
) {
  const stone = new Sprite(stoneTexture(owner, style));
  stone.anchor.set(0.5);
  stone.position.set(x, y);
  stone.width = stone.height = radius * 2.88;
  return parent.addChild(stone);
}

// ── Dice face (rounded ivory cube with deep-red pips, slight rotation) ─────
// Pixi's Graphics has no rotation per-call, so we use a short-lived Container
// at the dice's centre and rotate that.
export function drawDieFace(
  parent: Container,
  x: number,
  y: number,
  size: number,
  value: number,
  active: boolean,
  rotationRad: number,
  onClick?: () => void,
): void {
  const cx = x + size / 2;
  const cy = y + size / 2;
  const wrap = new Container();
  wrap.x = cx;
  wrap.y = cy;
  wrap.rotation = rotationRad;
  parent.addChild(wrap);

  // soft cast shadow under the cube
  const shadow = new Graphics();
  shadow
    .ellipse(2, size * 0.5 + 4, size * 0.55, size * 0.18)
    .fill({ color: palette.checkerShadow, alpha: 0.22 });
  wrap.addChild(shadow);

  const die = new Graphics();
  die
    .roundRect(-size / 2, -size / 2 + 4, size, size, size * 0.18)
    .fill(0x9c7445)
    .stroke({ color: 0x57371a, width: 1.5 });
  die
    .roundRect(-size / 2, -size / 2, size, size, size * 0.18)
    .fill(dieFaceGrad)
    .stroke({
      color: active ? palette.dieEdgeActive : palette.dieEdgeIdle,
      width: active ? stroke.dieActive : stroke.dieIdle,
      alpha: 0.9,
    });
  die.eventMode = onClick ? "static" : "none";
  die.cursor = onClick ? "pointer" : "default";
  die.hitArea = new Rectangle(-size / 2, -size / 2, size, size);
  if (onClick) {
    die.on("pointerup", onClick);
  }
  wrap.addChild(die);

  // Pip layout — coordinates are relative to the cube centre (range ±size/2).
  const o = size * 0.27; // pip offset from centre
  const layouts: Record<number, Array<[number, number]>> = {
    1: [[0, 0]],
    2: [
      [-o, -o],
      [o, o],
    ],
    3: [
      [-o, -o],
      [0, 0],
      [o, o],
    ],
    4: [
      [-o, -o],
      [o, -o],
      [-o, o],
      [o, o],
    ],
    5: [
      [-o, -o],
      [o, -o],
      [0, 0],
      [-o, o],
      [o, o],
    ],
    6: [
      [-o, -o],
      [o, -o],
      [-o, 0],
      [o, 0],
      [-o, o],
      [o, o],
    ],
  };
  const pipR = size * 0.085;
  const pip = new Graphics();
  for (const [px, py] of layouts[value] ?? []) {
    pip.circle(px, py + 1.5, pipR).fill(0xffffff);
    pip.circle(px, py, pipR).fill(palette.diePip);
  }
  pip.eventMode = shadow.eventMode = "none";
  wrap.addChild(pip);
}
