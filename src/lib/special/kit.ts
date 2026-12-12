/**
 * Drawing kit for the special themes' anime-style effects. A "bolt" is a jagged
 * polyline filled as a ribbon that tapers to needle points, painted three times
 * with additive blending: colored bloom, light body, white core.
 */

export interface Palette {
  accent: string;
  light: string;
  glow: string;
  /** A second hue for two-tone effects; derived from `light` when unset. */
  alt?: string;
}

export type Pt = { x: number; y: number };
type Base = (t: number) => { x: number; y: number; nx: number; ny: number };
interface Strand { pts: Pt[]; widths: number[] }
export interface Bolt extends Strand { spurs: Strand[] }

export const rand = (a: number, b: number) => a + Math.random() * (b - a);

/**
 * Set a glow radius in CSS px. Canvas shadows ignore the transform, so without
 * this every glow shrinks on a scaled (HiDPI) display.
 */
export function glowBlur(ctx: CanvasRenderingContext2D, px: number) {
  ctx.shadowBlur = px * ctx.getTransform().a;
}

/** Straight base curve from (x0, y0) to (x1, y1). */
export const line = (x0: number, y0: number, x1: number, y1: number): Base => {
  const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1;
  return (t) => ({ x: x0 + dx * t, y: y0 + dy * t, nx: -dy / len, ny: dx / len });
};

/** Quadratic Bézier base curve from p0 through control c to p1. */
export const curve = (p0: Pt, c: Pt, p1: Pt): Base => (t) => {
  const u = 1 - t;
  const x = u * u * p0.x + 2 * u * t * c.x + t * t * p1.x;
  const y = u * u * p0.y + 2 * u * t * c.y + t * t * p1.y;
  const tx = 2 * u * (c.x - p0.x) + 2 * t * (p1.x - c.x);
  const ty = 2 * u * (c.y - p0.y) + 2 * t * (p1.y - c.y);
  const len = Math.hypot(tx, ty) || 1;
  return { x, y, nx: -ty / len, ny: tx / len };
};

/** Midpoint displacement along a base curve. */
export function jag(base: Base, levels: number, amp: number, rough = 0.55): Pt[] {
  let d = [0, 0];
  let a = amp;
  for (let l = 0; l < levels; l++) {
    const nd: number[] = [];
    for (let i = 0; i < d.length - 1; i++) nd.push(d[i], (d[i] + d[i + 1]) / 2 + rand(-a, a));
    nd.push(d[d.length - 1]);
    d = nd;
    a *= rough;
  }
  const n = d.length - 1;
  return d.map((v, i) => {
    const b = base(i / n);
    return { x: b.x + b.nx * v, y: b.y + b.ny * v };
  });
}

/** Give a polyline lumpy, tapered widths and short thorny spurs. */
export function bolt(
  pts: Pt[],
  width: number,
  {
    profile = (t: number) => Math.pow(Math.sin(Math.PI * t), 0.55),
    lump = 0.6,
    spurs = 0,
    spurLen = [3, 7] as [number, number],
  } = {},
): Bolt {
  const n = pts.length - 1;
  const widths = pts.map((_, i) => width * profile(i / n) * (1 - lump / 2 + Math.random() * lump));
  const out: Bolt = { pts, widths, spurs: [] };
  for (let k = 0; k < spurs && n > 3; k++) {
    const i = Math.floor(rand(0.2, 0.8) * n);
    const p = pts[i], q = pts[Math.min(n, i + 1)], o = pts[Math.max(0, i - 1)];
    let dx = q.x - o.x, dy = q.y - o.y;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    const ang = rand(0.5, 1.1) * (Math.random() < 0.5 ? -1 : 1);
    const ex = dx * Math.cos(ang) - dy * Math.sin(ang), ey = dx * Math.sin(ang) + dy * Math.cos(ang);
    const L = rand(spurLen[0], spurLen[1]);
    const sp = jag(line(p.x, p.y, p.x + ex * L, p.y + ey * L), 1, L * 0.2);
    const w0 = widths[i] * 0.75;
    out.spurs.push({ pts: sp, widths: sp.map((_, j) => w0 * Math.pow(1 - j / (sp.length - 1), 0.9)) });
  }
  return out;
}

function ribbon(ctx: CanvasRenderingContext2D, pts: Pt[], widths: number[], k: number) {
  const n = pts.length;
  const L: number[] = [], R: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    const w = (widths[i] * k) / 2, nx = (-dy / len) * w, ny = (dx / len) * w;
    L.push(pts[i].x + nx, pts[i].y + ny);
    R.push(pts[i].x - nx, pts[i].y - ny);
  }
  ctx.beginPath();
  ctx.moveTo(L[0], L[1]);
  for (let i = 2; i < L.length; i += 2) ctx.lineTo(L[i], L[i + 1]);
  for (let i = R.length - 2; i >= 0; i -= 2) ctx.lineTo(R[i], R[i + 1]);
  ctx.closePath();
  ctx.fill();
}

export function drawBolt(ctx: CanvasRenderingContext2D, b: Bolt, pal: Palette, alpha = 1, glow = 1) {
  const parts: Strand[] = [b, ...b.spurs];
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = "lighter";
  ctx.shadowColor = pal.glow; glowBlur(ctx, 11 * glow); ctx.fillStyle = pal.accent;
  parts.forEach((p) => ribbon(ctx, p.pts, p.widths, 1.8));
  ctx.shadowColor = pal.light; glowBlur(ctx, 4); ctx.fillStyle = pal.light;
  parts.forEach((p) => ribbon(ctx, p.pts, p.widths, 1));
  ctx.shadowBlur = 0; ctx.fillStyle = "#fff";
  parts.forEach((p) => ribbon(ctx, p.pts, p.widths, 0.45));
  ctx.restore();
}

export function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, pal: Palette, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = "lighter";
  ctx.shadowColor = pal.light; glowBlur(ctx, 7); ctx.fillStyle = "#fff";
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

/** Four-point anime glint. */
export function sparkle(ctx: CanvasRenderingContext2D, x: number, y: number, R: number, pal: Palette, alpha = 1, rot = 0) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = "lighter";
  ctx.translate(x, y); ctx.rotate(rot);
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4, r = i % 2 === 0 ? R : R * 0.17;
    ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath();
  ctx.shadowColor = pal.light; glowBlur(ctx, 8); ctx.fillStyle = "#fff"; ctx.fill();
  ctx.restore();
}

/** Dim pulse used while transcribing, in step with the equalizer's breathing. */
export const breathe = (now: number) => 0.35 + 0.4 * (0.5 + 0.5 * Math.sin(now / 220));
