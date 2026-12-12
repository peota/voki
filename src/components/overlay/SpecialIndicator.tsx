import { useRef } from "react";
import { createPortal } from "react-dom";
import { audioLevelMonitor } from "../../lib/audioLevelMonitor";
import { syntheticLevel, TIMER_ROOM, type Palette, type SpecialEffect } from "../../lib/special";
import { useSpecialCanvas } from "../../hooks/useSpecialCanvas";

interface SpecialIndicatorProps {
  effect: SpecialEffect;
  palette: Palette;
  isRecording: boolean;
  isSpeaking: boolean;
  /** The timer is hidden: take its room too. */
  wide?: boolean;
  /** A message after transcribing, said by a panel effect in its own style. */
  message?: "translating" | "copied";
  /** The word said with the translating message ("Translating", "Polishing"). */
  caption?: string;
}

/**
 * A special theme's stand-in for the equalizer. Takes a slot in the pill and
 * draws on a canvas covering the whole overlay window, so the effect can
 * reach past the pill. Panel effects take no slot: they are the overlay.
 */
export function SpecialIndicator({ effect, palette, isRecording, isSpeaking, wide = false, message, caption }: SpecialIndicatorProps) {
  const slotRef = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bandsRef = useRef(new Float32Array(9));
  const speakingRef = useRef(isSpeaking);
  speakingRef.current = isSpeaking;

  useSpecialCanvas({
    canvasRef,
    slotRef: effect.panel ? undefined : slotRef,
    effect,
    palette,
    mode: isRecording ? "live" : (message ?? "processing"),
    caption,
    level: (now) => {
      const bands = bandsRef.current;
      if (!audioLevelMonitor.readBands(bands)) return speakingRef.current ? syntheticLevel(now) : 0;
      let max = 0, sum = 0;
      for (let i = 0; i < bands.length; i++) {
        sum += bands[i];
        if (bands[i] > max) max = bands[i];
      }
      // Normal speech lands mid-range; only loud peaks reach the big bursts
      return Math.min(1, 0.45 * max + 0.35 * Math.min(1, (sum / bands.length) * 1.8));
    },
  });

  return (
    <>
      {!effect.panel && (
        <span ref={slotRef} aria-hidden="true" className="block shrink-0" style={{ width: effect.slotWidth + (wide ? TIMER_ROOM : 0), height: 24 }} />
      )}
      {createPortal(
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="fixed inset-0 w-full h-full pointer-events-none"
          style={{ zIndex: 50 }}
        />,
        document.body,
      )}
    </>
  );
}
