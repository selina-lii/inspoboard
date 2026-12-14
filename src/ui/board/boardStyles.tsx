// Drawn boards (SPEC 7.1): a surface (cork, blackboard, whiteboard, felt) in a frame, drawn by the app (no picture
// files, so they stay sharp at all zoom levels). The board lies on the board: it moves and zooms with the cards and
// holds them all. The textures are SVG noise; `color` changes the color of the surface and keeps its texture.

import { useViewport } from "@xyflow/react";
import type { BoardFrame, BoardStyle, BoardSurface } from "../../core/types";

/** Ready-made boards for the menus. */
export const BOARD_PRESETS: readonly { id: string; label: string; style: BoardStyle }[] = [
  { id: "cork", label: "Cork board", style: { surface: "cork", frame: "wood" } },
  { id: "cork-black", label: "Cork board, black frame", style: { surface: "cork", frame: "black" } },
  { id: "blackboard", label: "Blackboard", style: { surface: "chalk", frame: "wood" } },
  { id: "whiteboard", label: "Whiteboard", style: { surface: "white", frame: "metal" } },
  { id: "felt", label: "Gray felt board", style: { surface: "felt", frame: "black" } },
];

export const SURFACE_LABELS: Record<BoardSurface, string> = { cork: "Cork", chalk: "Blackboard", white: "Whiteboard", felt: "Felt" };
export const FRAME_LABELS: Record<BoardFrame, string> = { wood: "Wood", black: "Black", metal: "Metal", none: "No frame" };

/** The color of each surface, when the style has no color of its own. */
export const SURFACE_COLORS: Record<BoardSurface, string> = { cork: "#b88552", chalk: "#2f3e36", white: "#f3f4f1", felt: "#8a8d91" };

/** The frame width, in board units. */
const FRAME_WIDTH: Record<BoardFrame, number> = { wood: 56, black: 48, metal: 26, none: 0 };

/** The preset that a style is, or null (a style of the user's own). */
export function presetOf(style: BoardStyle | null): string | null {
  if (style === null) return null;
  return BOARD_PRESETS.find((preset) => preset.style.surface === style.surface && preset.style.frame === style.frame && style.color === undefined)?.id ?? null;
}

/**
 * A tile of SVG noise as a CSS image: one color, with the noise as its alpha (alpha = slope × noise + offset, so a
 * steep slope gives specks and a gentle one gives clouds). `frequency`: "x y" for streaks (wood grain).
 */
function noise(frequency: string, octaves: number, color: string, slope: number, offset: number, seed = 1, size = 320): string {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16) / 255);
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='${size}' height='${size}'>` +
    `<filter id='n' x='0' y='0' width='100%' height='100%'><feTurbulence type='fractalNoise' baseFrequency='${frequency}' numOctaves='${octaves}' seed='${seed}' stitchTiles='stitch'/>` +
    `<feColorMatrix values='0 0 0 0 ${r!.toFixed(3)} 0 0 0 0 ${g!.toFixed(3)} 0 0 0 0 ${b!.toFixed(3)} ${slope} 0 0 0 ${offset}'/></filter>` +
    `<rect width='100%' height='100%' filter='url(#n)'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** The texture layers of each surface (over its color). */
const SURFACE_TEXTURES: Record<BoardSurface, string> = {
  // Cork: granules (dark and light specks), over broad patches.
  cork: [noise("0.85", 1, "#3a210d", 7, -4.1, 3), noise("0.7", 1, "#f6d3a4", 7, -4.75, 9), noise("0.9", 2, "#5a3517", 3, -1.75, 5), noise("0.012", 3, "#5a3517", 1.4, -0.62, 2, 640)].join(", "),
  // Blackboard: clouds of wiped chalk and fine dust.
  chalk: [noise("0.006", 3, "#ffffff", 0.55, -0.24, 4, 800), noise("1.1", 1, "#ffffff", 3, -2.25, 6), noise("0.03", 2, "#000000", 0.8, -0.38, 8, 640)].join(", "),
  // Whiteboard: a gloss, and the gray ghosts of old marker.
  white: [
    "linear-gradient(115deg, rgba(255,255,255,0) 0%, rgba(255,255,255,0.55) 38%, rgba(255,255,255,0) 52%)",
    noise("0.004 0.02", 2, "#7d8a94", 0.5, -0.27, 3, 800),
    noise("0.8", 1, "#000000", 1.4, -1.06, 2),
  ].join(", "),
  // Felt: fibers, light and dark, and soft mottling.
  felt: [noise("0.9", 3, "#000000", 1.1, -0.47, 2), noise("0.9", 3, "#ffffff", 0.9, -0.42, 7), noise("0.015", 2, "#000000", 0.7, -0.3, 4, 640)].join(", "),
};

/** The frame look: its texture and color, and the light and dark edges of its bevel. */
const FRAME_LOOKS: Record<Exclude<BoardFrame, "none">, { background: string; light: string; dark: string; miter: string }> = {
  wood: { background: `${noise("0.006 0.22", 2, "#8a5a24", 1.6, -0.55, 3, 640)}, linear-gradient(#e2bd84, #d4a96a)`, light: "rgba(255, 240, 210, 0.55)", dark: "rgba(80, 45, 10, 0.45)", miter: "rgba(90, 55, 15, 0.45)" },
  black: { background: `${noise("0.9", 1, "#ffffff", 1.5, -1.25, 2)}, linear-gradient(#2a2a2c, #161617)`, light: "rgba(255, 255, 255, 0.16)", dark: "rgba(0, 0, 0, 0.6)", miter: "rgba(255, 255, 255, 0.1)" },
  metal: { background: `${noise("0.002 0.6", 1, "#ffffff", 1.2, -0.45, 5, 640)}, linear-gradient(#dfe2e5, #a9afb5)`, light: "rgba(255, 255, 255, 0.7)", dark: "rgba(40, 45, 50, 0.45)", miter: "rgba(60, 65, 70, 0.4)" },
};

/** The CSS of a surface: its color and its texture. */
export function surfaceStyle(style: BoardStyle): React.CSSProperties {
  return { backgroundColor: style.color ?? SURFACE_COLORS[style.surface], backgroundImage: SURFACE_TEXTURES[style.surface] };
}

/** A drawn board at its place on the board (board coordinates): it moves and zooms with the cards, behind them. */
export function BoardStyleSheet({ style, box }: { style: BoardStyle; box: { x: number; y: number; w: number; h: number } }) {
  const { x, y, zoom } = useViewport();
  const width = FRAME_WIDTH[style.frame];
  const look = style.frame === "none" ? null : FRAME_LOOKS[style.frame];
  return (
    <div className="board-sheet" aria-hidden>
      <div
        className={`board-style frame-${style.frame}`}
        style={{
          width: box.w + 2 * width,
          height: box.h + 2 * width,
          padding: width,
          transform: `translate(${x + (box.x - width) * zoom}px, ${y + (box.y - width) * zoom}px) scale(${zoom})`,
          ...(look === null ? {} : { backgroundImage: look.background, boxShadow: `inset 3px 3px 0 ${look.light}, inset -3px -3px 0 ${look.dark}, 0 18px 50px rgba(0, 0, 0, 0.45)` }),
        }}
      >
        {look !== null && (["tl", "tr", "bl", "br"] as const).map((corner) => <span key={corner} className={`board-style-miter ${corner}`} style={{ width, height: width, color: look.miter }} />)}
        <div className={`board-style-surface surface-${style.surface}`} style={surfaceStyle(style)} />
      </div>
    </div>
  );
}
