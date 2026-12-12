import { useEffect, useRef, type RefObject } from "react";
import type { Palette, SpecialEffect, SpecialGeometry, SpecialMode } from "../lib/special";

const FPS = 12; // stepped, hand-drawn timing (the look of the references); effects may set their own
const FPS_REDUCED = 4;
const ATTACK_S = 0.035;
const RELEASE_S = 0.16;
const STILL_LEVEL = 0.12;
// Dev only: ?slow=N plays effects N times slower, for frame-by-frame captures
const TIME_SCALE = import.meta.env.DEV ? Number(new URLSearchParams(location.search).get("slow")) || 1 : 1;

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Runs a special theme's effect on `canvasRef`, positioned on `slotRef` (the
 * space the effect takes in its pill). Both are measured every frame, so the
 * canvas can sit anywhere above the slot. Panel effects pass no slot and get
 * the whole canvas. Each change of `mode` restarts the clock (`t`), so live
 * begins with recording; the effect's state starts fresh with live (or still)
 * and carries on through the modes after it, so transcribing and the messages
 * continue the same picture.
 * `level(now)` returns the raw voice level 0..1; it is smoothed here.
 */
export function useSpecialCanvas({
  canvasRef,
  slotRef,
  effect,
  palette,
  mode,
  level,
  caption,
}: {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  slotRef?: RefObject<HTMLElement | null>;
  effect: SpecialEffect;
  palette: Palette;
  mode: SpecialMode;
  level: (now: number) => number;
  /** The word panel effects say in the translating mode. */
  caption?: string;
}) {
  const levelRef = useRef(level);
  levelRef.current = level;
  const stateRef = useRef<{ effect: SpecialEffect; state: Record<string, unknown> } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const reduced = reducedMotion();
    if (mode === "live" || mode === "still" || stateRef.current?.effect !== effect) stateRef.current = { effect, state: {} };
    const state = stateRef.current.state;
    const clock = () => performance.now() / TIME_SCALE;
    const start = clock();
    let lastPaint = -Infinity;

    const paint = (now: number, L: number) => {
      const slot = slotRef?.current ?? null;
      if (slotRef && !slot) return;
      const c = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(c.width * dpr), h = Math.round(c.height * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const s = slot?.getBoundingClientRect();
      const g: SpecialGeometry = s
        ? { sx: s.left - c.left, sw: s.width, cy: s.top + s.height / 2 - c.top }
        : { sx: 0, sw: c.width, cy: c.height / 2 };
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
      const dt = Number.isFinite(lastPaint) ? Math.min(0.25, (now - lastPaint) / 1000) : 0;
      lastPaint = now;
      effect.draw({ ctx, g, cw: c.width, ch: c.height, level: L, now, t: Math.max(0, now - start), dt, mode, pal: palette, state, caption });
    };

    if (mode === "still") {
      const raf = requestAnimationFrame(() => paint(clock(), STILL_LEVEL));
      return () => cancelAnimationFrame(raf);
    }

    let shown = 0;
    let last = clock();
    let raf = 0;
    const interval = 1000 / (reduced ? FPS_REDUCED : effect.fps ?? FPS);
    const frame = () => {
      const now = clock();
      const dt = Math.min(0.1, Math.max(0, now - last) / 1000);
      last = now;
      if (mode === "live") {
        let target = levelRef.current(now);
        if (reduced) target = Math.min(target, 0.3);
        const k = 1 - Math.exp(-dt / (target > shown ? ATTACK_S : RELEASE_S));
        shown += (target - shown) * k;
      }
      if (now - lastPaint >= interval - 2) paint(now, mode === "live" ? shown : 0);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [canvasRef, slotRef, effect, palette, mode, caption]);
}
