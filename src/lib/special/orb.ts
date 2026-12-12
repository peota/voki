/**
 * Shared pieces of the energy-ball themes (Particle Globe, Ki Charge): a frame
 * in ball terms (center, radius, where flying bits may go) and color helpers.
 */
import type { Palette } from "./kit";
import type { SpecialFrame } from "./types";
import { captionWidth, type CaptionStyle } from "./captions";

export interface OrbFrame {
  ctx: CanvasRenderingContext2D;
  /** where the ball sits and its radius, CSS px */
  cx: number; cy: number; r: number;
  /** the area flying bits may use */
  bounds: { x0: number; y0: number; x1: number; y1: number };
  /** distance from the center to the nearest edge: glows and rings stay inside it */
  room: number;
  level: number; now: number; t: number; dt: number;
  mode: "live" | "processing" | "translating" | "copied";
  pal: Palette; state: Record<string, unknown>;
  caption?: string;
}

/** A panel frame as a ball centered in the window. Still frames (previews) show it fully formed. */
export function orbFrame(f: SpecialFrame): OrbFrame {
  const still = f.mode === "still";
  return {
    // 0.34 of the height leaves room for the glow inside the 80 px window
    ctx: f.ctx, cx: f.cw / 2, cy: f.ch / 2, r: Math.min(27, f.ch * 0.34, f.cw * 0.2),
    bounds: { x0: 0, y0: 0, x1: f.cw, y1: f.ch }, room: Math.min(f.cw, f.ch) / 2 - 1,
    level: f.level, now: f.now, t: still ? 10_000 : f.t, dt: f.dt,
    mode: f.mode === "still" ? "live" : f.mode, pal: f.pal, state: f.state, caption: f.caption,
  };
}

export type RGB = [number, number, number];
export const WHITE: RGB = [255, 255, 255];
export const BLACK: RGB = [0, 0, 0];
const hexRgb = (hex: string): RGB => { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
export const css = ([r, g, b]: RGB, a = 1) => `rgba(${r | 0},${g | 0},${b | 0},${a})`;
export const mix = (a: RGB, b: RGB, k: number): RGB => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

/** Rotate a color's hue; warm colors go toward magenta rather than orange. */
function companion([r, g, b]: RGB, deg: number): RGB {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  let h = 0, s = 0;
  if (d) {
    s = d / (1 - Math.abs(2 * l - 1));
    h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  if (h < 60 || h > 300) deg = -deg;
  h = (h + deg + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255];
}

export interface Tones { acc: RGB; lit: RGB; alt: RGB; deep: RGB }
const tones = new Map<string, Tones>();
/** The palette as RGB, plus the second hue (`alt`: the palette's own, or a companion tint) and a near-black of the accent (`deep`). */
export function tonesOf(pal: Palette): Tones {
  const key = pal.accent + (pal.alt ?? "");
  let t = tones.get(key);
  if (!t) {
    const acc = hexRgb(pal.accent), lit = hexRgb(pal.light);
    const alt = pal.alt ? hexRgb(pal.alt) : mix(companion(lit, 38), WHITE, 0.15);
    t = { acc, lit, alt, deep: mix(acc, BLACK, 0.82) };
    tones.set(key, t);
  }
  return t;
}

export const easeOut = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
export const easeBack = (x: number) => { x = Math.min(1, Math.max(0, x)); const c = 1.9; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
export const pulse = (now: number, ms = 1400) => 0.5 + 0.5 * Math.sin((now / ms) * Math.PI * 2);

/** A soft radial glow from r0 (alpha a) out to r1 (clear). */
export function halo(ctx: CanvasRenderingContext2D, cx: number, cy: number, r0: number, r1: number, c: RGB, a: number) {
  const g = ctx.createRadialGradient(cx, cy, r0, cx, cy, r1);
  g.addColorStop(0, css(c, a));
  g.addColorStop(1, css(c, 0));
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(cx, cy, r1, 0, Math.PI * 2); ctx.fill();
}

const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

/**
 * While translating, the ball slides left to make room for the caption beside
 * it, and back when the message ends. Returns the ball's center, where the
 * caption starts, and how far the slide has got (0..1, the caption's opacity).
 */
export function captionLayout(f: OrbFrame, style: CaptionStyle, gap = 12) {
  const st = f.state as { slide?: number };
  const target = f.mode === "translating" ? 1 : 0;
  st.slide = (st.slide ?? 0) + (target - (st.slide ?? 0)) * (1 - Math.exp(-f.dt / 0.09));
  const k = easeInOut(Math.min(1, Math.max(0, st.slide)));
  const shift = ((2 * f.r + gap + captionWidth(f.ctx, style, f.caption)) / 2 - f.r) * k;
  return { cx: f.cx - shift, textX: f.cx - shift + f.r + gap, k };
}
