import { bolt, curve, drawBolt, glowBlur, jag, line, rand, sparkle, type Palette, type Pt } from "./kit";
import { BUCHI_PATH, BUCHI_WIDTH } from "./buchiGlyphs";
import type { SpecialEffect, SpecialFrame } from "./types";

/**
 * Manga Eye: instead of the pill, a torn manga panel across the overlay
 * window. Black-and-white manga with screentone; the only color is one
 * glowing eye, in the chosen app color. Brushed white edges shed flakes, and a
 * "ブチッ" (snap!) sound effect shakes with the voice. When recording starts
 * the panel tears open from a crack and the eye snaps open; it glows and
 * crackles as you talk, blinks when you're quiet, and narrows while
 * transcribing. Translating adds a manga narration box; when the text is
 * copied the eye closes and a brushed checkmark replaces the sound effect.
 */

const FRAME_MS = 1000 / 12;
const INK = "#07060c";
const C = {
  skin: "#16141b",
  skinLit: "#2b2833",
  tone: "#4a4754",
  hair: "#d6d7dd",
  hairShade: "#a3a5b0",
  lock: "#c2c3ca",
  sclera: "#120f18",
  lash: "#cfd0d8",
};

// Design space, fitted into the canvas
const W = 330, H = 112;
const top = (x: number) => 54 - 40 * (x / W);
const bottom = (x: number) => 104 - 40 * (x / W);
const EYE = { x: 160, y: 64, dir: 1 as const, w: 96, h: 14, r: 16 };
const HAIR: [number, number] = [9, 16];
const SEED = 11;

// The awakening, one entry per cel frame. tear: how far the panel has torn
// open (0 = a crack); eye: how open the eye is.
const WAKE = [
  { tear: 0, eye: 0, flash: 0 },
  { tear: 0.15, eye: 0, flash: 0.5 },
  { tear: 0.55, eye: 0, flash: 0.25 },
  { tear: 0.95, eye: 0, flash: 0 },
  { tear: 1, eye: 0, flash: 0 },
  { tear: 1, eye: 0.35, flash: 0 },
  { tear: 1, eye: 1.08, flash: 1 },
  { tear: 1, eye: 1, flash: 0.5 },
];
const BLINK = [0.45, 0.06, 0.06, 0.5, 0.9];

function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const mix = (hex: string, toward: string, k: number) => {
  const a = parseInt(hex.slice(1), 16), b = parseInt(toward.slice(1), 16);
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - k) + ((b >> s) & 255) * k);
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
};
const withAlpha = (rgba: string, a: number) => rgba.replace(/[\d.]+\)$/, `${a.toFixed(2)})`);
// The strip narrows to torn points at both ends
const taper = (x: number) => Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, x / W))), 0.2);

interface Clump { x: number; w: number; len: number; lean: number }
interface Flake { x: number; y: number; pts: Pt[]; side: -1 | 1 }
interface Speck { x: number; y: number; vx: number; vy: number; age: number; life: number; r: number }
interface State {
  ready: boolean;
  top: Pt[];
  bottom: Pt[];
  clumps: Clump[];
  flakes: Flake[];
  nextBlink: number;
  blinkAt: number;
  specks: Speck[];
  spawn: number;
  burst: boolean;
  copiedBurst?: boolean;
}

function tornEdge(which: "top" | "bottom", rnd: () => number): Pt[] {
  const base = which === "top" ? top : bottom;
  const out = which === "top" ? -1 : 1;
  const pts: Pt[] = [];
  for (let x = 0; x <= W; x += 10) {
    let y = base(x) + (rnd() - 0.5) * 4;
    const r = rnd();
    if (r < 0.14) y += out * (5 + rnd() * 7); // spikes reaching out
    else if (r < 0.22) y -= out * 3; // notches biting in
    pts.push({ x: x + (rnd() - 0.5) * 3, y });
  }
  if (which === "top") pts[pts.length - 3].y -= 12; // the peak at the upper right
  return pts;
}

function init(st: State) {
  const rnd = seeded(SEED); // the torn shape, hair and flakes stay put between frames
  st.top = tornEdge("top", rnd);
  st.bottom = tornEdge("bottom", rnd);
  const eyeTopAt = (x: number) => (Math.abs(x - EYE.x) < EYE.w * 0.55 ? EYE.y - EYE.h * 1.9 - top(x) : Infinity);
  st.clumps = [];
  for (let sx = -10; sx < W + 10; ) {
    const w = 7 + rnd() * 9;
    const len = Math.min(HAIR[0] + rnd() * (HAIR[1] - HAIR[0]) + (rnd() < 0.2 ? 7 : 0), eyeTopAt(sx + w / 2) + 4);
    st.clumps.push({ x: sx + w / 2, w, len, lean: (rnd() - 0.5) * 3 });
    sx += w * (0.75 + rnd() * 0.2);
  }
  st.flakes = [];
  for (let i = 0; i < 12; i++) {
    const fx = 20 + rnd() * (W - 40);
    const side: -1 | 1 = rnd() < 0.55 ? -1 : 1;
    const fy = (side < 0 ? top(fx) : bottom(fx)) + side * (6 + rnd() * 14);
    const len = 4 + rnd() * 14, th = 1.5 + rnd() * 2.5;
    st.flakes.push({
      x: fx, y: fy, side,
      pts: [{ x: -len / 2, y: 0 }, { x: -len * 0.1, y: -th }, { x: len / 2, y: -th * 0.3 }, { x: len * 0.2, y: th * 0.6 }],
    });
  }
  st.nextBlink = 3500 + Math.random() * 2500;
  st.blinkAt = -1;
  st.specks = [];
  st.spawn = 0;
  st.burst = false;
  st.ready = true;
}

/** Edge points tapered at the ends and opened by `tear`; `calm` flattens spikes (for the window itself). */
function shape(pts: Pt[], tear: number, calm = false): Pt[] {
  return pts.map((p) => {
    const mid = (top(p.x) + bottom(p.x)) / 2;
    let y = p.y;
    if (calm) {
      const base = p.y < mid ? top(p.x) : bottom(p.x);
      y = base + Math.max(-2.5, Math.min(2.5, p.y - base));
    }
    return { x: p.x, y: mid + (y - mid) * tear * taper(p.x) };
  });
}

function contour(ctx: CanvasRenderingContext2D, a: Pt[], b: Pt[]) {
  ctx.beginPath();
  ctx.moveTo(a[0].x, a[0].y);
  for (const p of a) ctx.lineTo(p.x, p.y);
  for (let i = b.length - 1; i >= 0; i--) ctx.lineTo(b[i].x, b[i].y);
  ctx.closePath();
}
function poly(ctx: CanvasRenderingContext2D, pts: Pt[]) {
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
}

let tonePattern: CanvasPattern | null = null;
function screentone(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (!tonePattern) {
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    const t = c.getContext("2d")!;
    t.fillStyle = C.tone;
    for (const [x, y] of [[2, 2], [6, 6]]) { t.beginPath(); t.arc(x, y, 1.25, 0, Math.PI * 2); t.fill(); }
    tonePattern = ctx.createPattern(c, "repeat");
    tonePattern?.setTransform(new DOMMatrix().scale(0.45));
  }
  return tonePattern;
}

function hairPath(ctx: CanvasRenderingContext2D, clumps: Clump[], dy = 0) {
  // The bangs as one shape whose lower edge is the clumps' pointed tips
  ctx.beginPath();
  ctx.moveTo(-20, top(-20) - 40 + dy);
  ctx.lineTo(W + 20, top(W + 20) - 40 + dy);
  for (let i = clumps.length - 1; i >= 0; i--) {
    const c = clumps[i], prev = clumps[i - 1];
    const t = top(c.x) + dy;
    ctx.lineTo(c.x + c.w / 2, t + c.len * 0.45);
    ctx.lineTo(c.x + c.lean + c.w * 0.12, t + c.len * 0.85);
    ctx.lineTo(c.x + c.lean, t + c.len);
    ctx.lineTo(c.x + c.lean - c.w * 0.2, t + c.len * 0.8);
    if (prev) ctx.lineTo(c.x - c.w / 2, t + Math.min(c.len, prev.len) * 0.5);
  }
  ctx.closePath();
}

function drawEye(ctx: CanvasRenderingContext2D, pal: Palette, open: number, squint: number, glow: number) {
  const e = EYE;
  const inner = { x: e.x - e.dir * e.w / 2, y: e.y + 2 };
  const outer = { x: e.x + e.dir * e.w / 2, y: e.y - 2.5 };
  const mx = (inner.x + outer.x) / 2, my = (inner.y + outer.y) / 2;
  const up = { x: mx + e.dir * e.w * 0.12, y: my - e.h * 2 * open };
  const low = { x: mx + e.dir * e.w * 0.05, y: my + e.h * 1.2 * open * (1 - 0.5 * squint) };
  const topC = curve(inner, up, outer);

  if (open < 0.08) {
    // Shut: a fine pale lid line with lashes falling from it
    const lid = curve(inner, { x: mx, y: my + e.h * 0.6 }, outer);
    ctx.strokeStyle = C.lash; ctx.lineWidth = 1.1; ctx.lineCap = "round";
    ctx.beginPath();
    for (let i = 0; i <= 16; i++) { const p = lid(i / 16); if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); }
    ctx.stroke();
    ctx.lineWidth = 0.6;
    for (let i = 3; i <= 15; i += 1.5) {
      const p = lid(i / 16);
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + e.dir * (i / 16) * 3, p.y + 3 + (i / 16) * 2.5); ctx.stroke();
    }
    return;
  }

  const ix = e.x + e.dir * 1.5, iy = e.y + 1.5;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(inner.x, inner.y);
  ctx.quadraticCurveTo(up.x, up.y, outer.x, outer.y);
  ctx.quadraticCurveTo(low.x, low.y, inner.x, inner.y);
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle = C.sclera;
  ctx.fillRect(e.x - e.w, e.y - e.h * 3, e.w * 2, e.h * 6);
  // Iris in flat rings: dark rim, the color, a light core, then the pupil
  ctx.fillStyle = mix(pal.accent, "#000000", 0.45);
  ctx.beginPath(); ctx.arc(ix, iy, e.r, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = pal.accent;
  ctx.beginPath(); ctx.arc(ix, iy, e.r * 0.86, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = pal.light;
  ctx.beginPath(); ctx.arc(ix, iy + e.r * 0.12, e.r * 0.58, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.45)"; ctx.lineWidth = 0.6;
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + 0.2;
    ctx.beginPath();
    ctx.moveTo(ix + Math.cos(a) * e.r * 0.34, iy + Math.sin(a) * e.r * 0.34);
    ctx.lineTo(ix + Math.cos(a) * e.r * 0.8, iy + Math.sin(a) * e.r * 0.8);
    ctx.stroke();
  }
  ctx.fillStyle = mix(pal.accent, "#000000", 0.8);
  ctx.beginPath(); ctx.arc(ix, iy, e.r * 0.3, 0, Math.PI * 2); ctx.fill();
  // The lid's hard shadow across the top
  ctx.fillStyle = "rgba(5,4,8,0.8)";
  ctx.beginPath();
  for (let i = 0; i <= 12; i++) { const p = topC(i / 12); ctx.lineTo(p.x, p.y - 1); }
  for (let i = 12; i >= 0; i--) { const p = topC(i / 12); ctx.lineTo(p.x, p.y + e.h * 0.45); }
  ctx.closePath(); ctx.fill();
  ctx.restore();

  // The glow: the one soft thing in the panel, because the eye is a light
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const a = Math.min(1, 0.6 * glow);
  const halo = ctx.createRadialGradient(ix, iy, e.r * 0.4, ix, iy, e.r * 2.8);
  halo.addColorStop(0, withAlpha(pal.glow, a));
  halo.addColorStop(0.45, withAlpha(pal.glow, a * 0.3));
  halo.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = halo;
  ctx.beginPath(); ctx.arc(ix, iy, e.r * 2.8, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  // Catch-lights: a four-point star and two dots
  sparkle(ctx, ix - e.r * 0.3, iy - e.r * 0.05, e.r * 0.55, pal, 1, 0);
  ctx.fillStyle = "#ffffff";
  ctx.beginPath(); ctx.arc(ix + e.r * 0.35, iy + e.r * 0.35, e.r * 0.09, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(ix + e.r * 0.05, iy - e.r * 0.55, e.r * 0.06, 0, Math.PI * 2); ctx.fill();

  // The lid line glows in the eye's color and trails off past the outer corner
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.strokeStyle = pal.light; ctx.lineCap = "round";
  ctx.shadowColor = pal.glow;
  glowBlur(ctx, 6 * glow);
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  for (let i = 0; i <= 16; i++) { const p = topC(i / 16); if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); }
  ctx.quadraticCurveTo(outer.x + e.dir * e.w * 0.2, outer.y - e.h * 0.2, outer.x + e.dir * e.w * 0.45, outer.y - e.h * 0.9);
  ctx.stroke();
  ctx.restore();

  // Fine lashes fanning off the upper lid, and a few below
  ctx.strokeStyle = C.lash; ctx.lineWidth = 0.55; ctx.lineCap = "round";
  for (let i = 2; i <= 16; i++) {
    const t = i / 16, p = topC(t), len = 2.5 + t * 4;
    ctx.beginPath(); ctx.moveTo(p.x, p.y - 0.5); ctx.lineTo(p.x + e.dir * len * 0.6, p.y - len); ctx.stroke();
  }
  const lowC = curve(inner, low, outer);
  ctx.strokeStyle = "rgba(160,160,172,0.8)";
  ctx.beginPath();
  for (let i = 0; i <= 16; i++) { const p = lowC(i / 16); if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); }
  ctx.stroke();
  for (let i = 6; i <= 15; i += 2) {
    const p = lowC(i / 16);
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + e.dir, p.y + 2.2); ctx.stroke();
  }
}

function drawFace(ctx: CanvasRenderingContext2D, st: State, pal: Palette, open: number, squint: number, glow: number) {
  const e = EYE;
  ctx.fillStyle = C.skin;
  ctx.fillRect(-10, -10, W + 20, H + 20);
  // The face around the eye is screentoned grey; beyond it, everything falls to ink
  const around = () => {
    ctx.beginPath();
    ctx.moveTo(e.x - e.w * 0.78, e.y + e.h * 0.4);
    ctx.quadraticCurveTo(e.x - e.w * 0.2, e.y - e.h * 2.6, e.x + e.w * 0.68, e.y - e.h * 1.4);
    ctx.quadraticCurveTo(e.x + e.w * 0.85, e.y + e.h * 1.2, e.x + e.w * 0.45, e.y + e.h * 3.4);
    ctx.quadraticCurveTo(e.x - e.w * 0.25, e.y + e.h * 4, e.x - e.w * 0.78, e.y + e.h * 0.4);
    ctx.closePath();
  };
  ctx.fillStyle = C.skinLit;
  around();
  ctx.fill();
  const tone = screentone(ctx);
  if (tone) {
    ctx.fillStyle = tone;
    around();
    ctx.fill();
  }

  // The hair's hard black shadow, then the eye, then the hair over it
  ctx.fillStyle = INK;
  hairPath(ctx, st.clumps, 6);
  ctx.fill();
  drawEye(ctx, pal, open, squint, glow);
  ctx.fillStyle = C.hair;
  hairPath(ctx, st.clumps);
  ctx.fill();
  ctx.save();
  hairPath(ctx, st.clumps);
  ctx.clip();
  ctx.fillStyle = C.hairShade;
  ctx.beginPath();
  for (let x = -10; x <= W + 10; x += 5) ctx.lineTo(x, top(x) + 5);
  ctx.lineTo(W + 10, -40); ctx.lineTo(-10, -40);
  ctx.closePath(); ctx.fill();
  ctx.lineCap = "round";
  for (const c of st.clumps) {
    const t = top(c.x);
    ctx.strokeStyle = "#1d1d25"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(c.x - c.w / 2, t - 10); ctx.lineTo(c.x - c.w / 2 + 0.5, t + c.len * 0.5); ctx.stroke();
    ctx.strokeStyle = "rgba(60,60,72,0.7)"; ctx.lineWidth = 0.5;
    for (const k of [-0.18, 0.15]) {
      ctx.beginPath(); ctx.moveTo(c.x + c.w * k, t - 8); ctx.lineTo(c.x + c.w * k + c.lean * 0.6, t + c.len * 0.72); ctx.stroke();
    }
  }
  ctx.restore();

  // A big pale lock falling diagonally in front, past the outer corner of the eye
  const lx = e.x + e.w * 0.78;
  const lock: Pt[] = [
    { x: lx + 8, y: top(lx) - 10 }, { x: lx + 18, y: top(lx) - 10 },
    { x: lx - 2, y: bottom(lx) + 10 }, { x: lx - 11, y: bottom(lx) + 10 },
  ];
  ctx.fillStyle = C.lock;
  poly(ctx, lock);
  ctx.fill();
  if (tone) {
    ctx.fillStyle = tone;
    poly(ctx, [lock[1], { x: lock[1].x - 4, y: lock[1].y }, { x: lock[2].x - 4, y: lock[2].y }, lock[2]]);
    ctx.fill();
  }
  ctx.strokeStyle = INK; ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.moveTo(lock[0].x, lock[0].y); ctx.lineTo(lock[3].x, lock[3].y);
  ctx.moveTo(lock[1].x, lock[1].y); ctx.lineTo(lock[2].x, lock[2].y);
  ctx.stroke();
}

/** Crisp white brushed tears. `fine` thins them when the panel is drawn small. */
function drawEdges(ctx: CanvasRenderingContext2D, a: Pt[], b: Pt[], energy: number, fine: number) {
  const white: Palette = { accent: "#c4cbe8", light: "#ffffff", glow: "rgba(255,255,255,0.35)" };
  for (const edge of [a, b]) {
    for (let i = 0; i < edge.length - 1; i += 2) {
      const p = edge[i], q = edge[Math.min(edge.length - 1, i + 2)];
      const fade = Math.min(taper(p.x), taper(q.x));
      const pts = jag(line(p.x, p.y, q.x, q.y), 2, (0.8 + energy * 1.4) * fine, 0.6);
      const w = (2.5 + energy * 0.9) * (0.35 + 0.65 * fade) * fine;
      drawBolt(ctx, bolt(pts, w, {
        profile: (t) => 0.6 + 0.4 * Math.sin(Math.PI * t),
        lump: 0.4,
        spurs: Math.random() < 0.4 + energy * 0.35 ? 1 : 0,
        spurLen: [4 * fine, (7 + energy * 6) * fine],
      }), white, 0.97, (0.2 + energy * 0.4) * fine);
    }
  }
}

function drawFlakes(ctx: CanvasRenderingContext2D, st: State, tear: number, energy: number, fine: number) {
  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.shadowColor = "rgba(255,255,255,0.4)";
  glowBlur(ctx, 3);
  for (const f of st.flakes) {
    const j = 0.5 + energy * 1.5;
    ctx.save();
    ctx.translate(f.x + rand(-j, j), f.y - f.side * (1 - tear) * 10 + rand(-j, j));
    ctx.scale(fine, fine);
    ctx.globalAlpha = tear;
    poly(ctx, f.pts);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

/** The copied checkmark: one brush stroke, painted on frame by frame where the sound effect was. */
function drawBrushCheck(ctx: CanvasRenderingContext2D, t: number) {
  const progress = Math.min(1, (Math.floor(t / FRAME_MS) + 1) / 3);
  const P: Pt[] = [{ x: W - 80, y: 30 }, { x: W - 61, y: 50 }, { x: W - 22, y: 8 }];
  const L0 = Math.hypot(P[1].x - P[0].x, P[1].y - P[0].y), L1 = Math.hypot(P[2].x - P[1].x, P[2].y - P[1].y);
  const N = 22, pts: Pt[] = [];
  for (let i = 0; i <= N; i++) {
    const d = (i / N) * progress * (L0 + L1);
    const [a, b, k] = d < L0 ? [P[0], P[1], d / L0] : [P[1], P[2], (d - L0) / L1];
    pts.push({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
  }
  // a tapered ribbon: thin start, heavy at the turn, dry-brush tail
  const width = (u: number) => 2 + 7 * Math.sin(Math.PI * Math.min(1, u * 1.25)) * (u < 0.45 ? 0.75 : 1);
  const left: Pt[] = [], right: Pt[] = [];
  pts.forEach((p, i) => {
    const q = pts[Math.min(N, i + 1)], o = pts[Math.max(0, i - 1)];
    const dx = q.x - o.x, dy = q.y - o.y, len = Math.hypot(dx, dy) || 1;
    const w = width(((i / N) * progress * (L0 + L1)) / (L0 + L1)) / 2;
    left.push({ x: p.x - (dy / len) * w, y: p.y + (dx / len) * w });
    right.push({ x: p.x + (dy / len) * w, y: p.y - (dx / len) * w });
  });
  ctx.save();
  ctx.beginPath();
  left.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);
  ctx.closePath();
  ctx.lineJoin = "round";
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = INK;
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();
}

/** "Translating…" (or `word`) in a manga narration box, in canvas CSS px at the window's lower right. */
function drawNarration(ctx: CanvasRenderingContext2D, cw: number, ch: number, t: number, now: number, word = "Translating") {
  const frame = Math.floor(t / FRAME_MS);
  const pop = frame === 0 ? 0.6 : frame === 1 ? 1.06 : 1;
  ctx.save();
  ctx.font = `700 11px Inter, "Segoe UI", system-ui, sans-serif`;
  const tw = ctx.measureText(word).width + 12;
  const bw = tw + 14, bh = 20;
  ctx.translate(cw - bw / 2 - 8, ch - bh / 2 - 6);
  ctx.rotate(-0.045);
  ctx.scale(pop, pop);
  ctx.fillStyle = INK;
  ctx.fillRect(-bw / 2 + 2.5, -bh / 2 + 2.5, bw, bh);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(-bw / 2, -bh / 2, bw, bh);
  ctx.strokeStyle = INK; ctx.lineWidth = 1.5;
  ctx.strokeRect(-bw / 2, -bh / 2, bw, bh);
  ctx.fillStyle = INK;
  ctx.textBaseline = "middle";
  ctx.fillText(word, -bw / 2 + 7, 0.5);
  const x0 = -bw / 2 + 7 + tw - 12, shown = Math.floor(now / 380) % 4;
  for (let i = 0; i < shown; i++) ctx.fillRect(x0 + 2 + i * 3.6, 3, 1.8, 1.8);
  ctx.restore();
}

let buchi: Path2D | null = null;
function drawSfx(ctx: CanvasRenderingContext2D, energy: number) {
  // "ブチッ" (snap!) in white brush lettering, shaking with the voice
  buchi ??= new Path2D(BUCHI_PATH);
  const size = 32 + energy * 5;
  const shake = 0.4 + energy * 2;
  ctx.save();
  ctx.translate(W - 46 + rand(-shake, shake), 26 + rand(-shake, shake));
  ctx.rotate(-0.1);
  ctx.scale(size, size);
  ctx.translate(-BUCHI_WIDTH / 2, 0);
  ctx.lineJoin = "round";
  ctx.lineWidth = 4 / size;
  ctx.strokeStyle = INK;
  ctx.stroke(buchi);
  ctx.fillStyle = "#ffffff";
  ctx.fill(buchi);
  ctx.restore();
}

function spawnSpeck(st: State, edge: Pt[], fast: boolean) {
  const p = edge[1 + Math.floor(Math.random() * (edge.length - 2))];
  const out = p.y < (top(p.x) + bottom(p.x)) / 2 ? -1 : 1;
  st.specks.push({
    x: p.x, y: p.y,
    vx: rand(-14, 14) * (fast ? 2.2 : 1),
    vy: out * rand(6, 22) * (fast ? 1.8 : 1),
    age: 0, life: rand(0.35, 0.9), r: rand(0.6, 1.4),
  });
}

function draw(f: SpecialFrame) {
  const { ctx, cw, ch, level: Lv, t, dt, mode, pal, now } = f;
  const st = f.state as unknown as State;
  if (!st.ready) init(st);

  // Fit the design space into the canvas
  const k = Math.min(cw / (W + 20), ch / (H + 14));
  ctx.save();
  ctx.translate(cw / 2 - (W * k) / 2, ch / 2 - (H * k) / 2);
  ctx.scale(k, k);

  let tear = 1, open = 1, squint = 0, glow = 0.7, energy = 0.25, flash = 0;
  if (mode === "copied") {
    // a satisfied close: half shut for a frame, then shut; the edges flare once
    open = t < FRAME_MS ? 0.4 : 0.02; glow = 0.5; energy = t < 3 * FRAME_MS ? 0.75 : 0.2;
  } else if (mode === "processing" || mode === "translating") {
    open = 0.45; squint = 1; glow = 0.5 + 0.4 * (0.5 + 0.5 * Math.sin(now / 260)); energy = 0.1;
  } else if (mode === "still") {
    open = 0.95; glow = 0.7; energy = 0.2;
  } else {
    glow = 0.6 + 0.7 * Lv;
    energy = 0.2 + 0.8 * Lv;
    squint = Lv > 0.75 ? (Lv - 0.75) * 2 : 0; // a hard stare when loud
    const w = WAKE[Math.floor(t / FRAME_MS)];
    if (w) {
      tear = w.tear; open = w.eye; flash = w.flash;
      if (w.eye > 1) glow = 1.6;
    } else {
      if (t >= st.nextBlink) { st.blinkAt = t; st.nextBlink = t + 4000 + Math.random() * 3500; }
      const b = BLINK[Math.floor((t - st.blinkAt) / FRAME_MS)];
      if (st.blinkAt >= 0 && b !== undefined) open *= b;
    }
  }

  const tearing = Math.max(0.02, tear);
  const edgeTop = shape(st.top, tearing), edgeBottom = shape(st.bottom, tearing);

  // The window: the face, clipped to the torn strip's calm outline
  if (tear > 0.05) {
    ctx.save();
    contour(ctx, shape(st.top, tearing, true), shape(st.bottom, tearing, true));
    ctx.clip();
    drawFace(ctx, st, pal, open, squint, glow);
    const v = ctx.createLinearGradient(0, 0, W, 0);
    v.addColorStop(0, "rgba(7,6,12,0.9)"); v.addColorStop(0.14, "rgba(7,6,12,0)");
    v.addColorStop(0.86, "rgba(7,6,12,0)"); v.addColorStop(1, "rgba(7,6,12,0.9)");
    ctx.fillStyle = v;
    ctx.fillRect(-10, -10, W + 20, H + 20);
    ctx.restore();
  }

  // Thinner edges when the panel is small (k is CSS px per design unit)
  const fine = Math.min(1, Math.max(0.6, 0.35 + 0.65 * k));
  drawEdges(ctx, edgeTop, edgeBottom, Math.min(1, energy + flash * 0.8), fine);
  drawFlakes(ctx, st, tear, energy, fine);

  // Specks flying off the edges
  if (mode !== "still") {
    if (mode === "copied" && !st.copiedBurst) {
      st.copiedBurst = true;
      for (let i = 0; i < 14; i++) spawnSpeck(st, i % 2 ? edgeTop : edgeBottom, true);
    }
    if (flash && !st.burst && open > 1) {
      st.burst = true;
      for (let i = 0; i < 18; i++) spawnSpeck(st, i % 2 ? edgeTop : edgeBottom, true);
    }
    st.spawn += (mode === "live" ? 3 + 20 * Lv : 1.5) * dt;
    while (st.spawn >= 1 && st.specks.length < 60) { st.spawn -= 1; spawnSpeck(st, Math.random() < 0.5 ? edgeTop : edgeBottom, false); }
    for (const p of st.specks) { p.age += dt; p.x += p.vx * dt; p.y += p.vy * dt; }
    st.specks = st.specks.filter((p) => p.age < p.life);
  }
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = "#ffffff";
  for (const p of st.specks) {
    ctx.globalAlpha = Math.pow(1 - p.age / p.life, 1.3);
    ctx.fillRect(p.x - p.r / 2, p.y - p.r / 2, p.r, p.r * (1 + Math.abs(p.vy) / 25));
  }
  ctx.restore();

  // Glints over the eye when it snaps open, and on loud peaks
  const glint = flash > 0.6 ? flash : mode === "live" && Lv > 0.8 && Math.random() < 0.35 ? 0.7 : 0;
  if (glint && open > 0.5) sparkle(ctx, EYE.x + EYE.dir * EYE.w * 0.3, EYE.y - EYE.h * 2.6, 4 + 3 * glint, pal, glint, 0.2);

  if (mode === "copied") drawBrushCheck(ctx, t);
  else if (tear > 0.9) drawSfx(ctx, mode === "live" ? Lv : 0);
  ctx.restore();
  if (mode === "translating") drawNarration(ctx, cw, ch, t, now, f.caption);
}

export const mangaEye: SpecialEffect = { slotWidth: 0, panel: true, draw };
