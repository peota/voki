import { bolt, breathe, dot, drawBolt, jag, line, rand, sparkle, type Pt } from "./kit";
import type { SpecialEffect } from "./types";

/** Live Wire: one bolt between two electrodes; jolts, thickens and sparks with the voice. */
export const liveWire: SpecialEffect = {
  slotWidth: 64,
  draw({ ctx, g, level: L, now, mode, pal }) {
    const processing = mode === "processing";
    const x0 = g.sx + 3, x1 = g.sx + g.sw - 3, cy = g.cy;
    const a = processing ? breathe(now) : 0.55 + 0.45 * Math.min(1, L * 2.2);
    const amp = processing ? 1.2 : 1.4 + 10 * L;
    const pinned = (pts: Pt[]) => pts.map((q, i) => ({ x: q.x, y: cy + (q.y - cy) * Math.sin((Math.PI * i) / (pts.length - 1)) }));
    const base = line(x0, cy, x1, cy);
    drawBolt(
      ctx,
      bolt(pinned(jag(base, 4, amp, 0.6)), processing ? 1.4 : 1.3 + 2.6 * L, {
        profile: (t) => 0.45 + 0.55 * Math.sin(Math.PI * t),
        lump: 0.5 + 0.4 * L,
        spurs: L > 0.35 ? Math.round(1 + 3 * L) : 0,
        spurLen: [3, 4 + 8 * L],
      }),
      pal, a, 0.6 + L,
    );
    if (!processing && L > 0.5) drawBolt(ctx, bolt(pinned(jag(base, 3, amp * 0.8, 0.6)), 0.9 + L, { lump: 0.8 }), pal, 0.55);
    dot(ctx, x0, cy, 1.7, pal, a);
    dot(ctx, x1, cy, 1.7, pal, a);
    if (!processing && L > 0.6 && Math.random() < 0.5) sparkle(ctx, rand(x0, x1), cy + rand(-14, 14), rand(2.5, 4.5), pal, 0.9, rand(0, 0.7));
  },
};
