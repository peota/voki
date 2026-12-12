import { glowBlur, rand, type Palette } from "./kit";
import { WHITE, css, mix, tonesOf } from "./orb";

/**
 * "Translating…" (or another word, e.g. "Polishing…") drawn on the canvas in a theme's own style, for the panel
 * themes that replace the pill: "glow" (thin glowing text over a stream of
 * dots) or "cel" (bold anime lettering with an ink outline and speed lines).
 * The dots after the word fill in one by one; the width never changes.
 */
export type CaptionStyle = "glow" | "cel";

const WORD = "Translating";
const FAMILY = `Inter, "Segoe UI", system-ui, sans-serif`;
const FONT: Record<CaptionStyle, string> = {
  glow: `500 12px ${FAMILY}`,
  cel: `italic 800 12.5px ${FAMILY}`,
};
const DOTS_W = 13;

/** Width of the caption, dots included, CSS px. */
export function captionWidth(ctx: CanvasRenderingContext2D, style: CaptionStyle, word = WORD): number {
  ctx.save();
  ctx.font = FONT[style];
  const w = ctx.measureText(word).width + DOTS_W;
  ctx.restore();
  return w;
}

/** How many of the three dots show, cycling. */
const dotsShown = (now: number) => Math.floor(now / 380) % 4;

/** The caption with its left edge at x, centered on cy. */
export function drawCaption(ctx: CanvasRenderingContext2D, style: CaptionStyle, x: number, cy: number, alpha: number, now: number, pal: Palette, word = WORD) {
  if (alpha <= 0.01) return;
  const T = tonesOf(pal);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = FONT[style];
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  const w = ctx.measureText(word).width;
  const shown = dotsShown(now);

  if (style === "glow") {
    // a stream of dots flowing under the word
    ctx.globalCompositeOperation = "lighter";
    const step = 3.5, off = (now / 45) % step;
    for (let px = x + off; px < x + w + DOTS_W; px += step) {
      const a = 0.18 + 0.4 * (0.5 + 0.5 * Math.sin(px / 9 - now / 160));
      ctx.fillStyle = css(T.alt, a);
      ctx.fillRect(px, cy + 9, 1, 1);
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.shadowColor = pal.glow; glowBlur(ctx, 6);
    ctx.fillStyle = css(mix(T.lit, WHITE, 0.55));
    ctx.fillText(word, x, cy);
    for (let i = 0; i < shown; i++) {
      ctx.beginPath(); ctx.arc(x + w + 3 + i * 4, cy + 3.5, 1.1, 0, Math.PI * 2); ctx.fill();
    }
  } else {
    // speed lines behind, boiling each frame like the ki aura
    ctx.strokeStyle = css(T.lit, 0.55);
    ctx.lineWidth = 1;
    for (const dy of [-7, 7.5]) {
      const x0 = x - rand(4, 10);
      ctx.beginPath(); ctx.moveTo(x0, cy + dy); ctx.lineTo(x0 + (w + DOTS_W) * rand(0.45, 0.9), cy + dy); ctx.stroke();
    }
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 3.5;
    ctx.fillStyle = "#ffffff";
    ctx.strokeText(word, x, cy);
    ctx.fillText(word, x, cy);
    for (let i = 0; i < shown; i++) {
      ctx.beginPath(); ctx.arc(x + w + 3.5 + i * 4.2, cy + 3.5, 1.5, 0, Math.PI * 2);
      ctx.lineWidth = 2; ctx.stroke(); ctx.fill();
    }
  }
  ctx.restore();
}
