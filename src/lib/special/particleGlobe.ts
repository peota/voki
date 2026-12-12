import { glowBlur, rand } from "./kit";
import { BLACK, WHITE, captionLayout, css, easeOut, halo, mix, orbFrame, pulse, tonesOf, type OrbFrame } from "./orb";
import { drawCaption } from "./captions";
import type { SpecialEffect } from "./types";

/**
 * Particle Globe: a rotating sphere of stippled light with silky ribbons in a
 * companion tint flowing over it. Silent, it idles small, dim and slow; the
 * voice swells it, spins it up, lights the ribbons, streams particles off the
 * surface, and every syllable sends a ring out. While translating it slides
 * aside for a glowing caption; when the text is copied, its dots fly together
 * into a checkmark.
 */
type V3 = [number, number, number];
const norm = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
interface Ribbon { u: V3; v: V3; n: V3; ph: number; span: number; w: number; tw: number; wob: number; k: number }
interface Shed { x: number; y: number; vx: number; vy: number; life: number; max: number }
interface Ring { age: number; strength: number }
interface Globe {
  r: number; pts: Float32Array; scat: Float32Array; ribbons: Ribbon[]; shed: Shed[]; rings: Ring[];
  spin: number; flow: number; prevL: number; kick: number; sinceRing: number; checkRing: boolean;
}

// The checkmark the dots fly into, in ball radii from the center
const CHECK: [number, number][] = [[-0.62, 0.04], [-0.17, 0.47], [0.66, -0.5]];
const SEG = [Math.hypot(CHECK[1][0] - CHECK[0][0], CHECK[1][1] - CHECK[0][1]), Math.hypot(CHECK[2][0] - CHECK[1][0], CHECK[2][1] - CHECK[1][1])];
/** A point on the checkmark: u in 0..1 along it, w across it. */
function onCheck(u: number, w: number): [number, number] {
  const d = u * (SEG[0] + SEG[1]);
  const [a, b] = d < SEG[0] ? [CHECK[0], CHECK[1]] : [CHECK[1], CHECK[2]];
  const k = d < SEG[0] ? d / SEG[0] : (d - SEG[0]) / SEG[1];
  const len = d < SEG[0] ? SEG[0] : SEG[1];
  const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
  return [a[0] + (b[0] - a[0]) * k + nx * w, a[1] + (b[1] - a[1]) * k + ny * w];
}

function initGlobe(r: number): Globe {
  const n = Math.round(Math.min(1100, Math.max(200, 0.85 * r * r)));
  const pts = new Float32Array(n * 3), scat = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n, rad = Math.sqrt(1 - y * y), phi = i * 2.399963 + rand(-0.35, 0.35);
    pts.set(norm([Math.cos(phi) * rad + rand(-0.03, 0.03), y + rand(-0.03, 0.03), Math.sin(phi) * rad + rand(-0.03, 0.03)]), i * 3);
    scat[i] = rand(0.6, 2.6);
  }
  const ribbons: Ribbon[] = [];
  for (let k = 0; k < 4; k++) {
    const u = norm([rand(-1, 1), rand(-1, 1), rand(-1, 1)]);
    const v = norm(cross(u, norm([rand(-1, 1), rand(-1, 1), rand(-1, 1)])));
    ribbons.push({ u, v, n: cross(u, v), ph: rand(0, 6.28), span: rand(2.8, 4.2), w: rand(0.3, 0.48), tw: rand(0.6, 1.4), wob: rand(0.2, 0.38), k: rand(0, 10) });
  }
  return { r, pts, scat, ribbons, shed: [], rings: [], spin: rand(0, 6), flow: 0, prevL: 0, kick: 0, sinceRing: 1, checkRing: false };
}

export function drawParticleGlobe(f: OrbFrame) {
  const { ctx, cy, level: L, t, dt, mode, now } = f;
  const lay = captionLayout(f, "glow");
  const cx = lay.cx;
  let g = f.state.globe as Globe | undefined;
  if (!g || g.r !== f.r) g = f.state.globe = initGlobe(f.r);
  const T = tonesOf(f.pal);
  const processing = mode !== "live"; // transcribing, translating, copied: calm
  const wake = mode === "live" ? easeOut(t / 750) : 1;
  // copied: the dots fly into a checkmark
  const check = mode === "copied" ? easeOut(t / 380) : 0;
  if (check >= 1 && !g.checkRing) { g.checkRing = true; g.rings.push({ age: 0, strength: 1 }); }
  // energy: normal speech (level ~0.3-0.6) already reaches most of the range
  const E = processing ? 0.25 : Math.min(1, L * 1.8);

  // a syllable onset kicks a ring out and a quick flare
  g.sinceRing += dt;
  if (!processing && L - g.prevL > 0.06 && L > 0.22 && g.sinceRing > 0.18) {
    g.rings.push({ age: 0, strength: Math.min(1, 0.5 + L) });
    g.kick = 1;
    g.sinceRing = 0;
  }
  g.prevL = L;
  g.kick *= Math.exp(-dt / 0.16);

  g.spin += dt * (processing ? 1.6 : 0.22 + 2.8 * E);
  g.flow += dt * (processing ? 0.8 : 0.3 + 3.2 * E);
  const R = f.r * (processing ? 0.92 + 0.04 * pulse(now, 1100) : 0.84 + 0.2 * E + 0.05 * g.kick) * (0.4 + 0.6 * wake);
  const glowA = processing ? 0.5 + 0.25 * pulse(now) : Math.min(1, 0.3 + 0.7 * E + 0.3 * g.kick);
  const ribbonA = processing ? 0.6 : Math.min(1, 0.18 + 0.82 * E + 0.3 * g.kick);

  ctx.save();
  // backdrop: a dark glass bead, so it reads on light desktops too
  halo(ctx, cx, cy, R * 0.8, Math.max(R * 0.85, Math.min(f.room, R * (1.3 + 0.45 * E))), T.acc, (0.14 + 0.4 * glowA) * wake);
  const bead = ctx.createRadialGradient(cx - R * 0.25, cy - R * 0.3, R * 0.1, cx, cy, R);
  bead.addColorStop(0, css(mix(T.acc, BLACK, 0.72), 0.78 * wake));
  bead.addColorStop(1, css(mix(T.acc, BLACK, 0.5 - 0.15 * E), 0.72 * wake));
  ctx.fillStyle = bead;
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();

  // projection: spin around y, fixed tilt toward the viewer
  const ca = Math.cos(g.spin), sa = Math.sin(g.spin), cb = Math.cos(0.38), sb = Math.sin(0.38);
  const proj = (x: number, y: number, z: number, rr: number): V3 => {
    const x1 = x * ca + z * sa, z1 = -x * sa + z * ca;
    return [cx + x1 * rr, cy + (y * cb - z1 * sb) * rr, y * sb + z1 * cb];
  };

  // dots are batched by color and brightness: 2 colors x 6 steps
  const STEPS = 6;
  const buckets: number[][] = Array.from({ length: 2 * STEPS }, () => []);
  const put = (c: 0 | 1, a: number, x: number, y: number) => {
    buckets[c * STEPS + Math.max(0, Math.min(STEPS - 1, Math.floor(a * STEPS)))].push(x, y);
  };

  // shell
  const n = g.pts.length / 3;
  for (let i = 0; i < n; i++) {
    const [x, y, z] = proj(g.pts[i * 3], g.pts[i * 3 + 1], g.pts[i * 3 + 2], R * (1 + g.scat[i] * (1 - wake)));
    const edge = 1 - Math.abs(z);
    const lightSide = Math.max(0, ((cy - y) / R) * 0.6 + ((cx - x) / R) * 0.4);
    const a = (0.08 + (0.22 * (z + 1)) / 2 + 0.6 * Math.pow(edge, 4) * (0.4 + lightSide)) * (0.4 + 0.6 * glowA);
    if (check > 0) {
      const [tx, ty] = onCheck((i * 0.618034) % 1, (((i * 7919) % 100) / 100 - 0.5) * 0.16);
      put(0, a + (0.95 - a) * check, x + (cx + tx * R - x) * check, y + (cy + ty * R - y) * check);
    } else put(0, a * wake, x, y);
  }

  // ribbons: silky sheets of dots flowing along wobbling great circles, flaring off at the ends
  const ALONG = Math.round(40 + R * 2.2), ACROSS = 9;
  for (const rb of g.ribbons) {
    const flow = g.flow * (0.8 + rb.k * 0.03);
    for (let i = 0; i < ALONG; i++) {
      const s = i / (ALONG - 1);
      const th = rb.ph + flow * 0.6 + s * rb.span, ct = Math.cos(th), st = Math.sin(th);
      const wob = rb.wob * Math.sin(s * 7.5 + flow * 1.7 + rb.k);
      const bx = rb.u[0] * ct + rb.v[0] * st + rb.n[0] * wob, by = rb.u[1] * ct + rb.v[1] * st + rb.n[1] * wob, bz = rb.u[2] * ct + rb.v[2] * st + rb.n[2] * wob;
      const width = rb.w * Math.sin(Math.PI * s) * Math.cos(rb.tw * s * 6.28 + flow + rb.k);
      const flare = 1 + 0.22 * Math.pow(Math.max(0, (s - 0.82) / 0.18), 2) * (0.3 + 1.2 * E);
      const fade = Math.sin(Math.PI * s);
      for (let j = 0; j < ACROSS; j++) {
        const o = (j / (ACROSS - 1) - 0.5) * width;
        const p = norm([bx + rb.n[0] * o, by + rb.n[1] * o, bz + rb.n[2] * o]);
        const [x, y, z] = proj(p[0], p[1], p[2], R * flare * (1 + (0.02 * j) / ACROSS));
        const a = (z > 0 ? 0.75 + 0.25 * z : 0.3 + 0.2 * (1 + z)) * fade * ribbonA * (1 - check);
        put(1, a * wake, x, y);
      }
    }
  }

  // rings sent out by syllables: a circle of dots racing outward, flattened
  // into a wide ellipse so it stays inside the short window
  g.rings = g.rings.filter((rg) => {
    rg.age += dt;
    const k = rg.age / 0.5;
    if (k >= 1) return false;
    const e = easeOut(k), rx = R * (1.04 + 1.1 * e), ry = Math.min(f.room - 1, R * (1.04 + 0.5 * e)), dots = Math.round(36 + R * 1.6);
    for (let i = 0; i < dots; i++) {
      const a = (i / dots) * Math.PI * 2 + rand(-0.03, 0.03);
      put(i % 3 ? 0 : 1, rg.strength * (1 - k), cx + Math.cos(a) * rx, cy + Math.sin(a) * ry);
    }
    return true;
  });

  // particles stream off the surface while you talk
  const rate = processing ? 3 : E > 0.15 ? 8 + 90 * E * E : 0.6;
  for (let spawn = rate * dt; spawn > 0; spawn -= 1) {
    if (Math.random() >= spawn) continue;
    const a = rand(0, Math.PI * 2), sp = rand(8, 24) * (0.6 + E);
    g.shed.push({ x: cx + Math.cos(a) * R, y: cy + Math.sin(a) * R, vx: Math.cos(a) * sp - Math.sin(a) * sp * 0.6, vy: Math.sin(a) * sp * 0.7 + Math.cos(a) * sp * 0.4, life: 0, max: rand(0.5, 1.2) });
  }
  const b = f.bounds;
  g.shed = g.shed.filter((p) => {
    p.life += dt; p.x += p.vx * dt; p.y += p.vy * dt;
    if (p.life > p.max || p.x < b.x0 || p.x > b.x1 || p.y < b.y0 || p.y > b.y1) return false;
    put(Math.random() < 0.4 ? 1 : 0, 0.9 * (1 - p.life / p.max), p.x, p.y);
    return true;
  });

  ctx.globalCompositeOperation = "lighter";
  const d = Math.max(0.6, Math.min(1, R / 32));
  const shellColor = mix(T.lit, T.acc, 0.35);
  for (let c = 0; c < 2; c++) {
    for (let s = 0; s < STEPS; s++) {
      const arr = buckets[c * STEPS + s];
      if (!arr.length) continue;
      ctx.fillStyle = css(c === 0 ? shellColor : T.alt, Math.min(1, ((s + 0.5) / STEPS) * 1.25));
      ctx.beginPath();
      for (let k = 0; k < arr.length; k += 2) ctx.rect(arr[k] - d / 2, arr[k + 1] - d / 2, d, d);
      ctx.fill();
    }
  }
  // rim light across the top
  const rim = ctx.createLinearGradient(cx - R, cy - R, cx + R * 0.6, cy + R);
  const rimA = glowA * wake * (1 - check);
  rim.addColorStop(0, css(mix(T.lit, WHITE, 0.4), 0.85 * rimA));
  rim.addColorStop(0.55, css(T.lit, 0.25 * rimA));
  rim.addColorStop(1, css(T.alt, 0.5 * rimA));
  ctx.strokeStyle = rim;
  ctx.lineWidth = 0.8 + 0.6 * E;
  ctx.shadowColor = f.pal.glow; glowBlur(ctx, Math.min(3 + 6 * glowA, f.room - R));
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
  drawCaption(ctx, "glow", lay.textX, cy, lay.k, now, f.pal, f.caption);
}

/** Particle Globe floats on its own in the overlay window, in place of the pill. */
export const particleGlobe: SpecialEffect = {
  slotWidth: 0,
  panel: true,
  fps: 30, // the stippling needs smooth motion; at 12 fps it strobes
  draw: (f) => drawParticleGlobe(orbFrame(f)),
};
