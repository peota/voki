import { useRef, useEffect, useMemo } from "react";
import { audioLevelMonitor } from "../../lib/audioLevelMonitor";

interface WaveIndicatorProps {
  isRecording: boolean;
  isSpeaking: boolean;
  /** Odd number of bars: 9 beside the timer, 13 when the timer is hidden. */
  bars?: number;
}

const BAR_W = 3;
const GAP = 3;
const MAX_H = 24;
const MIN_H = 3; // a dot: listening, nothing heard

// Resting shape while transcribing; the 9-bar one is the wave the theme cards draw.
const REST_SHAPES: Record<number, number[]> = {
  9: [6, 10, 16, 9, 18, 12, 7, 14, 8],
  13: [6, 9, 7, 12, 16, 10, 18, 13, 8, 15, 9, 11, 6],
};

/**
 * Per-bar layout for `count` bars. Speech is loudest around 250-500 Hz (about
 * a third of the way up the bands), so the loudest bands sit in the middle and
 * quieter ones fan outwards alternately: a voice peaks in the centre, and every
 * bar still moves on its own. For 9 bars this is [7, 5, 4, 3, 2, 1, 0, 6, 8].
 */
function barLayout(count: number) {
  const peak = (count - 1) * 0.3125;
  const ranked = Array.from({ length: count }, (_, i) => i).sort((a, b) => Math.abs(a - peak) - Math.abs(b - peak) || a - b);
  const mid = (count - 1) / 2;
  const bandAt = new Array<number>(count);
  ranked.forEach((band, k) => {
    bandAt[mid + Math.ceil(k / 2) * (k % 2 ? -1 : 1)] = band;
  });
  // Outer bars top out a little lower, which keeps the silhouette rounded
  const envelope = bandAt.map((_, i) => 0.72 + 0.28 * Math.cos(((i - mid) / (count - 1)) * Math.PI));
  const rest = (REST_SHAPES[count] ?? Array.from({ length: count }, (_, i) => 10 + 6 * Math.sin(i * 1.7))).map((h) => h / 18);
  return { bandAt, envelope, rest };
}

const ATTACK_S = 0.035;
const RELEASE_S = 0.16;
const RELEASE_REDUCED_S = 0.4;

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Stand-in levels when there is no microphone to read (VAD failed, or the dev preview). */
function synthesize(out: Float32Array, t: number) {
  for (let b = 0; b < out.length; b++) {
    const v =
      0.45 +
      0.3 * Math.sin(t * (5.1 + b * 0.9) + b * 1.7) +
      0.2 * Math.sin(t * (11.3 - b * 0.6) + b * 0.4);
    out[b] = Math.max(0, Math.min(1, v)) * (1 - b * 0.06);
  }
}

/**
 * The recording pill's equalizer: nine bars driven by the microphone, one
 * frequency band each, updated straight on the DOM every frame (no React
 * renders). Settles into a still wave while transcribing.
 */
export function WaveIndicator({ isRecording, isSpeaking, bars: BARS = 9 }: WaveIndicatorProps) {
  const barsRef = useRef<(HTMLSpanElement | null)[]>([]);
  const { bandAt: BAND_AT, envelope: ENVELOPE, rest: REST } = useMemo(() => barLayout(BARS), [BARS]);
  const speakingRef = useRef(isSpeaking);
  speakingRef.current = isSpeaking;

  useEffect(() => {
    const bars = barsRef.current;
    const setHeights = (fn: (i: number) => number, transition: string) => {
      for (let i = 0; i < BARS; i++) {
        const bar = bars[i];
        if (!bar) continue;
        bar.style.transition = transition;
        bar.style.height = `${fn(i).toFixed(1)}px`;
      }
    };

    if (!isRecording) {
      setHeights((i) => MIN_H + REST[i] * (MAX_H - MIN_H) * 0.75, "height 300ms ease-out");
      return;
    }

    const bands = new Float32Array(BARS);
    const shown = new Float32Array(BARS);
    const reduced = reducedMotion();
    let last = performance.now();
    let raf = 0;

    const frame = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;

      if (!audioLevelMonitor.readBands(bands)) {
        if (speakingRef.current) synthesize(bands, now / 1000);
        else bands.fill(0);
      }

      if (reduced) {
        // One level for all bars: still shows you're heard, without the flicker
        let sum = 0;
        for (let b = 0; b < BARS; b++) sum += bands[b];
        bands.fill(Math.min(1, (sum / BARS) * 1.6));
      }

      const attack = 1 - Math.exp(-dt / ATTACK_S);
      const release = 1 - Math.exp(-dt / (reduced ? RELEASE_REDUCED_S : RELEASE_S));
      for (let i = 0; i < BARS; i++) {
        const target = bands[BAND_AT[i]] * ENVELOPE[i] * (reduced ? REST[i] * 0.5 + 0.5 : 1);
        shown[i] += (target - shown[i]) * (target > shown[i] ? attack : release);
      }
      setHeights((i) => MIN_H + shown[i] * (MAX_H - MIN_H), "none");
      raf = requestAnimationFrame(frame);
    };

    setHeights(() => MIN_H, "height 150ms ease-out");
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [isRecording, BARS, BAND_AT, ENVELOPE, REST]);

  return (
    <div
      aria-hidden="true"
      // While transcribing (not recording) the wave breathes, after a short delay so
      // fast results don't flicker.
      className={`flex flex-shrink-0 items-center justify-center transition-opacity duration-300 ${
        isRecording ? "" : "animate-processing"
      }`}
      style={{
        gap: GAP,
        height: MAX_H,
        width: BARS * BAR_W + (BARS - 1) * GAP,
        opacity: isRecording ? (isSpeaking ? 1 : 0.6) : 0.4,
      }}
    >
      {REST.map((_, i) => (
        <span
          key={i}
          ref={(el) => {
            barsRef.current[i] = el;
          }}
          className="block shrink-0 rounded-full"
          style={{ width: BAR_W, height: MIN_H, background: "linear-gradient(to top, var(--color-accent-light) 35%, var(--color-accent-alt))" }}
        />
      ))}
    </div>
  );
}
