import type { OverlayTheme } from "../../stores/appStore";
import type { SpecialEffect } from "./types";
import { liveWire } from "./liveWire";
import { awakened } from "./awakened";
import { mangaEye } from "./mangaEye";
import { particleGlobe } from "./particleGlobe";
import { kiCharge } from "./kiCharge";

export type { SpecialEffect, SpecialFrame, SpecialGeometry, SpecialMode } from "./types";
export { TIMER_ROOM } from "./types";
export type { Palette } from "./kit";

/**
 * Overlay themes drawn in place of the equalizer, in the user's chosen color
 * (see paletteFor in src/lib/colors.ts). "equalizer" has no entry: it's the
 * WaveIndicator component. Panel effects (mangaeye, the energy balls) replace the pill itself.
 */
export const OVERLAY_EFFECTS: Partial<Record<OverlayTheme, SpecialEffect>> = {
  livewire: liveWire,
  awakened,
  mangaeye: mangaEye,
  particleglobe: particleGlobe,
  kicharge: kiCharge,
};

/** Stand-in voice for previews and when the microphone can't be read. */
export function syntheticLevel(now: number): number {
  const t = now / 1000;
  const syllable = Math.max(0, Math.sin(t * 9.5) * 0.6 + Math.sin(t * 3.7 + 1) * 0.4);
  const phrase = Math.sin(t * 0.9) > -0.55 ? 1 : 0; // short pauses between phrases
  return Math.min(1, syllable * phrase * 1.15);
}
