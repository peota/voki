import type { Palette } from "./kit";

/**
 * live: follows the voice. processing: transcribing. still: one quiet frame (theme card at rest).
 * translating / copied: the messages after transcribing; only panel effects get these (they say
 * them in their own style), slot effects make way for the pill's text.
 */
export type SpecialMode = "live" | "processing" | "still" | "translating" | "copied";

/** Where to draw, in canvas CSS px: the slot the effect takes in its pill. */
export interface SpecialGeometry {
  sx: number; // slot left
  sw: number; // slot width
  cy: number; // slot vertical centre
}

export interface SpecialFrame {
  ctx: CanvasRenderingContext2D;
  g: SpecialGeometry;
  /** Canvas size in CSS px (panel effects draw across all of it). */
  cw: number;
  ch: number;
  /** Smoothed voice level, 0..1 (0 unless live). */
  level: number;
  /** Clock, ms. */
  now: number;
  /** Ms since this mode started: live begins when recording starts. */
  t: number;
  /** Seconds since the previous frame. */
  dt: number;
  mode: SpecialMode;
  pal: Palette;
  /** Scratch memory for the effect: fresh when live or still starts, kept through the modes after it. */
  state: Record<string, unknown>;
  /** The word panel effects say in the translating mode ("Translating", "Polishing"). */
  caption?: string;
}

/** Extra slot width an effect gets when the timer is hidden: the timer's room. */
export const TIMER_ROOM = 34;

export interface SpecialEffect {
  /** Width the effect takes in the pill beside the timer (plus TIMER_ROOM without it). */
  slotWidth: number;
  /**
   * Draws its own shape across the whole overlay window instead of sitting in
   * the pill, through recording, transcribing, translating and copied (errors use the pill).
   */
  panel?: boolean;
  /** Frames per second; 12 (the stepped, hand-drawn timing) when unset. */
  fps?: number;
  draw(f: SpecialFrame): void;
}
