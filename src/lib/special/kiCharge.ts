import { glowBlur, rand, sparkle } from "./kit";
import { WHITE, captionLayout, css, easeBack, easeOut, mix, orbFrame, pulse, tonesOf, type OrbFrame } from "./orb";
import { drawCaption } from "./captions";
import type { SpecialEffect } from "./types";

/**
 * Ki Charge: a flat, cel-shaded anime energy ball with a boiling spiky aura
 * and rings whipping around it. It bursts into being with a white flash;
 * the voice grows the aura and pulls speed lines in toward it. While
 * translating it slides aside for bold anime lettering; when the text is
 * copied it bursts in a flash and leaves a cel-shaded checkmark.
 */
interface Ring { a: number; sp: number; tilt: number; rot: number; len: number; rad: number }
interface Streak { ang: number; dist: number; sp: number; len: number; w: number; white: boolean }
interface Charge { r: number; rings: Ring[]; streaks: Streak[] }

function initCharge(r: number): Charge {
  const rings: Ring[] = [];
  for (let k = 0; k < 3; k++) rings.push({ a: rand(0, 6.28), sp: rand(5, 8) * (k % 2 ? -1 : 1), tilt: rand(0.25, 0.5), rot: rand(-0.9, 0.9), len: rand(1.6, 2.4), rad: rand(1.12, 1.32) });
  return { r, rings, streaks: [] };
}

/** A tapered crescent along an ellipse: thick in the middle, needle points at the ends. */
function crescent(ctx: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number, rot: number, a0: number, len: number, w: number) {
  const N = 16, out: [number, number][] = [], inn: [number, number][] = [];
  const cr = Math.cos(rot), sr = Math.sin(rot);
  for (let i = 0; i <= N; i++) {
    const s = i / N, a = a0 + s * len, th = w * Math.sin(Math.PI * s);
    const p = (k: number): [number, number] => {
      const x = Math.cos(a) * (rx + k), y = Math.sin(a) * (ry + k * (ry / rx));
      return [cx + x * cr - y * sr, cy + x * sr + y * cr];
    };
    out.push(p(th / 2));
    inn.push(p(-th / 2));
  }
  ctx.beginPath();
  out.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  for (let i = inn.length - 1; i >= 0; i--) ctx.lineTo(inn[i][0], inn[i][1]);
  ctx.closePath();
}

/** The copied finale: a flash, sparks and lines bursting out, and a cel-shaded checkmark stamped in. */
function drawCheck(f: OrbFrame, cx: number) {
  const { ctx, cy, t, pal } = f;
  const T = tonesOf(pal);
  const r = f.r * 0.78;
  ctx.save();
  // a hard two-frame flash, cut rather than faded (a fade reads as a grey disc)
  if (t < 170) {
    ctx.fillStyle = "#fff";
    ctx.beginPath(); ctx.arc(cx, cy, r * (t < 85 ? 1.1 : 1.5), 0, Math.PI * 2); ctx.fill();
  }
  // lines bursting outward
  const k = easeOut(t / 320);
  if (k < 1) {
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = css(mix(T.lit, WHITE, 0.4), 1 - k);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + 0.2, ca = Math.cos(a), sa = Math.sin(a);
      const d0 = r * (1.1 + 0.9 * k), d1 = Math.min(f.room * (Math.abs(sa) > 0.5 ? 1 : 2.6), d0 + r * 0.9);
      ctx.beginPath();
      ctx.moveTo(cx + ca * d1, cy + sa * d1);
      ctx.lineTo(cx + ca * d0 - sa * 1.6, cy + sa * d0 + ca * 1.6);
      ctx.lineTo(cx + ca * d0 + sa * 1.6, cy + sa * d0 - ca * 1.6);
      ctx.closePath(); ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
  }
  // the check, stamped in with an overshoot: accent outline, light body, white highlight
  const s = easeBack(Math.max(0, t - 120) / 260) * r * 1.2;
  if (s > 0.5) {
    const path = (dx: number, dy: number) => {
      ctx.beginPath();
      ctx.moveTo(cx + dx - 0.62 * s, cy + dy + 0.02 * s);
      ctx.lineTo(cx + dx - 0.16 * s, cy + dy + 0.46 * s);
      ctx.lineTo(cx + dx + 0.7 * s, cy + dy - 0.5 * s);
    };
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.shadowColor = pal.glow; glowBlur(ctx, 8);
    ctx.strokeStyle = pal.accent; ctx.lineWidth = s * 0.5; path(0, 0); ctx.stroke();
    glowBlur(ctx, 0); ctx.shadowColor = "transparent";
    ctx.strokeStyle = css(T.lit); ctx.lineWidth = s * 0.3; path(0, 0); ctx.stroke();
    ctx.strokeStyle = "#fff"; ctx.lineWidth = s * 0.12; path(-s * 0.04, -s * 0.05); ctx.stroke();
  }
  if (t > 120 && t < 700 && Math.random() < 0.5) {
    const a = rand(0, 6.28), d = r * rand(1.2, 1.6);
    sparkle(ctx, cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.7, rand(2.5, 4), pal, 0.95, rand(0, 0.8));
  }
  ctx.restore();
}

export function drawKiCharge(f: OrbFrame) {
  const { ctx, cy, level: L, t, dt, mode, now, pal } = f;
  const lay = captionLayout(f, "cel");
  const cx = lay.cx;
  if (mode === "copied") { drawCheck(f, cx); return; }
  let c = f.state.charge as Charge | undefined;
  if (!c || c.r !== f.r) c = f.state.charge = initCharge(f.r);
  const T = tonesOf(pal);
  const live = mode === "live";
  const processing = !live; // transcribing, translating: calm
  const size = processing ? 0.92 + 0.06 * pulse(now, 900) : 0.86 + 0.2 * L;
  // 0.78: room for the aura's spikes inside the window
  const R = f.r * 0.78 * (live ? easeBack(t / 330) : 1) * size;
  if (R < 0.5) return;

  ctx.save();
  // the first frames: a white flash bursts out as the ball forms, cut after
  // two frames rather than faded (a fade reads as a grey disc)
  if (live && t < 170) {
    ctx.fillStyle = "#fff";
    ctx.beginPath(); ctx.arc(cx, cy, f.r * (t < 85 ? 0.8 : 1.4), 0, Math.PI * 2); ctx.fill();
  }

  // speed lines pulled in toward the ball while you talk
  const b = f.bounds;
  const reach = Math.max(b.x1 - cx, cx - b.x0, b.y1 - cy, cy - b.y0);
  if (!processing && L > 0.08) {
    for (let spawn = (6 + 40 * L) * dt; spawn > 0; spawn -= 1) {
      if (Math.random() < spawn) c.streaks.push({ ang: rand(0, 6.28), dist: rand(R * 2.2, reach), sp: rand(160, 320) * (0.7 + L), len: rand(8, 22) * (0.7 + L), w: rand(0.8, 1.8), white: Math.random() < 0.35 });
    }
  }
  const outside = (x: number, y: number) => x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1;
  ctx.globalCompositeOperation = "lighter";
  c.streaks = c.streaks.filter((s) => {
    s.dist -= s.sp * dt;
    if (s.dist < R * 1.25 || processing) return false;
    const ca = Math.cos(s.ang), sa = Math.sin(s.ang), d1 = s.dist + s.len;
    const x0 = cx + ca * s.dist, y0 = cy + sa * s.dist, x1 = cx + ca * d1, y1 = cy + sa * d1;
    if (outside(x0, y0) && outside(x1, y1)) return true;
    // a wedge: sharp at the far end, blunt toward the ball
    ctx.fillStyle = s.white ? "rgba(255,255,255,0.9)" : css(T.lit, 0.85);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x0 - sa * s.w, y0 + ca * s.w);
    ctx.lineTo(x0 + sa * s.w, y0 - ca * s.w);
    ctx.closePath(); ctx.fill();
    return true;
  });

  // aura: two flat, boiling, spiky layers (redrawn every frame, cel style)
  ctx.globalCompositeOperation = "source-over";
  const spikes = (count: number, rIn: number, rOut: number) => {
    ctx.beginPath();
    for (let i = 0; i < count * 2; i++) {
      const a = (i / (count * 2)) * Math.PI * 2 + rand(-0.06, 0.06);
      const up = 1 + 0.25 * Math.max(0, -Math.sin(a)); // flames lean upward
      const rr = Math.min(f.room - 2, i % 2 ? rIn * rand(0.98, 1.04) : rOut * rand(0.85, 1.1) * up);
      const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.closePath();
  };
  const auraOut = processing ? 1.22 : 1.25 + 0.5 * L;
  ctx.shadowColor = pal.glow; glowBlur(ctx, 6);
  ctx.fillStyle = css(T.acc, 0.55);
  spikes(11, R * 1.08, R * auraOut);
  ctx.fill();
  glowBlur(ctx, 0); ctx.shadowColor = "transparent";
  ctx.fillStyle = css(T.acc, 0.95);
  spikes(14, R * 1.02, R * (1 + (auraOut - 1) * 0.55));
  ctx.fill();

  // the ball: hard cel bands, light to white, offset toward the top-left
  const blob = (rr: number, o: number) => {
    ctx.beginPath();
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2, k = rr * rand(0.97, 1.03);
      const x = cx + o + Math.cos(a) * k, y = cy + o + Math.sin(a) * k;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.closePath();
  };
  ctx.fillStyle = css(T.lit); blob(R, 0); ctx.fill();
  ctx.fillStyle = css(mix(T.lit, WHITE, 0.55)); blob(R * 0.74, -R * 0.1); ctx.fill();
  ctx.fillStyle = "#fff"; blob(R * 0.46, -R * 0.16); ctx.fill();

  // rings whipping around it
  ctx.fillStyle = css(mix(T.lit, WHITE, 0.6), 0.95);
  for (const rg of c.rings) {
    rg.a += rg.sp * dt * (processing ? 0.45 : 0.8 + 0.6 * L);
    crescent(ctx, cx, cy, R * rg.rad, R * rg.rad * rg.tilt * 2, rg.rot, rg.a, rg.len, Math.max(1.4, R * 0.13));
    ctx.fill();
  }

  // a spark now and then
  if (!processing && L > 0.45 && Math.random() < 0.45) {
    const a = rand(0, 6.28), d = R * rand(1.3, 1.8);
    sparkle(ctx, cx + Math.cos(a) * d, cy + Math.sin(a) * d, rand(2.5, 4.5) * (R / 26 + 0.4), pal, 0.95, rand(0, 0.8));
  }
  ctx.restore();
  drawCaption(ctx, "cel", lay.textX, cy, lay.k, now, pal, f.caption);
}

/** Ki Charge floats on its own in the overlay window, in place of the pill. */
export const kiCharge: SpecialEffect = {
  slotWidth: 0,
  panel: true,
  draw: (f) => drawKiCharge(orbFrame(f)),
};
