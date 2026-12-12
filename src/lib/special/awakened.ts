import { bolt, breathe, curve, dot, drawBolt, glowBlur, jag, rand, sparkle, type Palette, type Pt } from "./kit";
import type { SpecialEffect, SpecialFrame } from "./types";

/**
 * Awakened: a pair of glowing anime eyes. They snap open with a flare when
 * recording starts, burn brighter and throw crackling veins and embers as you
 * talk, blink now and then, and narrow to a dim glow while transcribing.
 */

const FRAME_MS = 1000 / 12; // one cel frame
const EYE_W = 21; // inner tip to outer tip
const EYE_H = 7.5; // depth of the lower lid when fully open
const GAP = 7; // between the inner tips
const SLANT_IN = 2.2; // inner tips sit lower...
const SLANT_OUT = -3.2; // ...outer tips higher: the angry slant
const LIFT = 2; // the lower lids hang, so lift the pair to sit centred in the pill

// The awakening, one entry per cel frame from the moment recording starts
const WAKE = [
  { open: 0.04, glow: 0.5, alpha: 0.55, veins: 0 },
  { open: 0.32, glow: 0.9, alpha: 0.85, veins: 0 },
  { open: 1.18, glow: 2.3, alpha: 1, veins: 1, flash: 1 },
  { open: 1.05, glow: 1.8, alpha: 1, veins: 0.85, flash: 0.55 },
  { open: 1, glow: 1.35, alpha: 1, veins: 0.6 },
];
const BLINK = [0.3, 0.04, 0.4, 0.85]; // open-factor per cel frame

interface Ember { x: number; y: number; vx: number; vy: number; age: number; life: number; r: number }
interface EyesState { embers: Ember[]; nextBlink: number; blinkAt: number; spawn: number; burst: boolean }

interface Eye {
  s: number; // -1 left, +1 right
  inner: Pt;
  outer: Pt;
  top: Pt; // control points of the two lids
  bottom: Pt;
  u: Pt; // unit vector inner -> outer (outward and up)
  n: Pt; // unit normal pointing down
  centre: Pt;
}

function makeEye(cx: number, cy: number, s: number, open: number): Eye {
  const inner = { x: cx + (s * GAP) / 2, y: cy + SLANT_IN };
  const outer = { x: cx + s * (GAP / 2 + EYE_W), y: cy + SLANT_OUT };
  const ax = outer.x - inner.x, ay = outer.y - inner.y, len = Math.hypot(ax, ay);
  const u = { x: ax / len, y: ay / len };
  let n = { x: -u.y, y: u.x };
  if (n.y < 0) n = { x: -n.x, y: -n.y };
  const at = (t: number, k: number) => ({ x: inner.x + ax * t + n.x * k, y: inner.y + ay * t + n.y * k });
  return {
    s, inner, outer, u, n,
    top: at(0.5, -EYE_H * 0.2 * open), // upper lid: nearly straight, a hard angry line
    bottom: at(0.58, EYE_H * 2 * open), // lower lid: the round belly
    centre: at(0.52, EYE_H * 0.45 * open),
  };
}

const lid = (e: Eye, which: "top" | "bottom", t: number) => curve(e.inner, e[which], e.outer)(t);

function eyePath(ctx: CanvasRenderingContext2D, e: Eye) {
  ctx.beginPath();
  ctx.moveTo(e.inner.x, e.inner.y);
  ctx.quadraticCurveTo(e.top.x, e.top.y, e.outer.x, e.outer.y);
  ctx.quadraticCurveTo(e.bottom.x, e.bottom.y, e.inner.x, e.inner.y);
  ctx.closePath();
}

function drawEye(ctx: CanvasRenderingContext2D, e: Eye, pal: Palette, glow: number, alpha: number) {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  // Bloom: a tight glow, then a wide one
  ctx.globalAlpha = alpha;
  ctx.fillStyle = pal.accent;
  ctx.shadowColor = pal.glow;
  glowBlur(ctx, 9 * glow);
  eyePath(ctx, e);
  ctx.fill();
  ctx.globalAlpha = alpha * 0.7;
  glowBlur(ctx, 22 * glow);
  ctx.fill();
  // Body: white-hot centre fading to the light tint at the lids
  ctx.globalAlpha = alpha;
  ctx.shadowColor = pal.light;
  glowBlur(ctx, 4);
  const grad = ctx.createRadialGradient(e.centre.x, e.centre.y, 0, e.centre.x, e.centre.y, EYE_W * 0.55);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(0.4, "#f2fcff");
  grad.addColorStop(0.8, pal.light);
  grad.addColorStop(1, pal.accent);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
}

// Rotate the outward axis up (negative) or down (positive) by `deg`
const aim = (e: Eye, deg: number): Pt => {
  const r = (deg * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
  return { x: e.u.x * c + e.n.x * sn, y: e.u.y * c + e.n.y * sn };
};

/**
 * Where the cracks grow, most prominent first. They sweep outward and hug the
 * eye like the reference: one along the brow, one wrapping under the lower
 * lid, then a flick off the outer corner and a short one over the lid.
 * `bend` curves the crack: positive arcs upward, negative sags below.
 */
const VEINS: { from: (e: Eye) => Pt; deg: number; len: number; bend: number }[] = [
  { from: (e) => lid(e, "top", 0.7), deg: -16, len: 17, bend: 0.22 },
  { from: (e) => lid(e, "bottom", 0.55), deg: 20, len: 15, bend: -0.28 },
  { from: (e) => e.outer, deg: -42, len: 9, bend: 0.15 },
  { from: (e) => lid(e, "top", 0.38), deg: -36, len: 8, bend: 0.2 },
];

function drawVeins(ctx: CanvasRenderingContext2D, e: Eye, pal: Palette, count: number, reach: number) {
  const up = { x: -e.n.x, y: -e.n.y };
  for (let i = 0; i < count; i++) {
    const v = VEINS[i];
    const p0 = v.from(e);
    const dir = aim(e, v.deg + rand(-6, 6));
    const L = v.len * reach * rand(0.85, 1.12);
    const p1 = { x: p0.x + dir.x * L, y: p0.y + dir.y * L };
    const bend = (v.bend + rand(-0.06, 0.06)) * L;
    const c = { x: (p0.x + p1.x) / 2 + up.x * bend, y: (p0.y + p1.y) / 2 + up.y * bend };
    const pts = jag(curve(p0, c, p1), 3, 0.7 + reach * 0.9, 0.6);
    drawBolt(
      ctx,
      bolt(pts, 0.75 + 0.55 * reach, {
        profile: (t) => Math.pow(1 - t, 0.55) * Math.min(1, 0.4 + t * 5),
        lump: 0.5,
        spurs: i < 2 && reach > 0.6 ? 1 : 0,
        spurLen: [2, 3 + 3 * reach],
      }),
      pal, 0.9, 0.7,
    );
  }
}

function spawnEmber(st: EyesState, e: Eye, fast: boolean) {
  const p = Math.random() < 0.6 ? lid(e, "top", rand(0.3, 1)) : lid(e, "bottom", rand(0.4, 1));
  st.embers.push({
    x: p.x, y: p.y,
    vx: e.s * (fast ? rand(12, 34) : rand(3, 12)),
    vy: fast ? rand(-28, 6) : -rand(6, 20),
    age: 0, life: rand(0.6, 1.4), r: rand(0.5, 1.25),
  });
}

function draw(f: SpecialFrame) {
  const { ctx, g, level: L, t, dt, mode, pal, now } = f;
  const st = f.state as unknown as EyesState;
  if (!st.embers) {
    st.embers = [];
    st.nextBlink = rand(2500, 5000);
    st.blinkAt = -1;
    st.spawn = 0;
    st.burst = false;
  }

  let open: number, glow: number, alpha: number, veins: number, flash = 0;
  if (mode === "processing") {
    open = 0.42; glow = 0.55; alpha = breathe(now) + 0.15; veins = 0;
  } else if (mode === "still") {
    open = 0.85; glow = 0.85; alpha = 0.95; veins = 0.3;
  } else {
    open = 0.85 + 0.12 * L;
    glow = 0.75 + 0.95 * L;
    alpha = 0.9 + 0.1 * L;
    veins = L;
    const k = WAKE[Math.floor(t / FRAME_MS)];
    if (k) {
      // The awakening owns its frames: a clean dark slit, then the flare. The
      // voice only adds once the eyes are open.
      const opened = k.open > 0.5;
      open = k.open;
      glow = opened ? Math.max(glow, k.glow) : k.glow;
      alpha = k.alpha;
      veins = opened ? Math.max(veins, k.veins) : -1;
      flash = k.flash ?? 0;
    } else {
      // blink now and then
      if (t >= st.nextBlink) { st.blinkAt = t; st.nextBlink = t + rand(2800, 6000); }
      const b = BLINK[Math.floor((t - st.blinkAt) / FRAME_MS)];
      if (st.blinkAt >= 0 && b !== undefined) open *= b;
    }
  }

  const cx = g.sx + g.sw / 2;
  // With the whole pill to itself (timer hidden) the pair grows a little
  const grow = Math.min(1.22, Math.max(1, g.sw / 86));
  ctx.save();
  ctx.translate(cx, g.cy);
  ctx.scale(grow, grow);
  ctx.translate(-cx, -g.cy);
  // a tremble when loud
  const shake = mode === "live" && L > 0.7 ? (L - 0.7) * 2.2 : 0;
  const ox = shake ? rand(-shake, shake) : 0, oy = shake ? rand(-shake, shake) : 0;
  const cy = g.cy - LIFT + oy;
  const eyes = [makeEye(cx + ox, cy, -1, open), makeEye(cx + ox, cy, 1, open)];

  // Embers: burst on waking, then a stream that follows the voice
  if (mode === "still" && st.embers.length === 0) {
    for (const e of eyes) for (let i = 0; i < 4; i++) { spawnEmber(st, e, false); st.embers[st.embers.length - 1].age = rand(0, 0.9); }
  }
  if (flash && !st.burst) {
    st.burst = true;
    for (const e of eyes) for (let i = 0; i < 9; i++) spawnEmber(st, e, true);
  }
  if (mode !== "still") {
    const waking = mode === "live" && t < 2 * FRAME_MS; // no embers until the eyes open
    const rate = waking ? 0 : mode === "processing" ? 0.8 : 2 + 22 * L; // per second, both eyes
    st.spawn += rate * dt;
    while (st.spawn >= 1 && st.embers.length < 70) { st.spawn -= 1; spawnEmber(st, eyes[Math.random() < 0.5 ? 0 : 1], false); }
    for (const p of st.embers) { p.age += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy -= 6 * dt; }
    st.embers = st.embers.filter((p) => p.age < p.life);
  }

  // Veins behind the eyes, so the white-hot eyes sit on top
  const count = veins < 0 ? 0 : veins <= 0.05 ? (mode === "live" && Math.random() < 0.2 ? 1 : 0) : Math.min(4, 1 + Math.floor(veins * 4));
  const reach = 0.45 + 0.75 * veins;
  for (const e of eyes) drawVeins(ctx, e, pal, count, reach);
  for (const e of eyes) drawEye(ctx, e, pal, glow, alpha);
  for (const p of st.embers) dot(ctx, p.x, p.y, p.r, pal, Math.pow(1 - p.age / p.life, 1.2) * 0.9);
  if (flash) {
    for (const e of eyes) sparkle(ctx, e.outer.x + e.s * 1.5, e.outer.y - 1, 7 * flash, pal, flash, 0.15 * e.s);
  }
  ctx.restore();
}

export const awakened: SpecialEffect = { slotWidth: 72, draw };
