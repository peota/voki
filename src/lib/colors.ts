import type { Theme } from "../stores/appStore";
import type { Palette } from "./special";

/**
 * The color choices (Settings → Appearance → Color), in spectrum order. Each is
 * two-tone: a main accent, a light tint, and a second hue (`alt`) the overlay
 * effects mix in. Must match the [data-theme] blocks in globals.css.
 */
export const COLORS: { id: Theme; name: string; accent: string; light: string; alt: string }[] = [
  { id: "ember", name: "Ember", accent: "#ff4a2b", light: "#ff9d6b", alt: "#ffd23f" },
  { id: "kitsune", name: "Kitsune", accent: "#ff7629", light: "#ffb27a", alt: "#ff3f6c" },
  { id: "royalgold", name: "Royal Gold", accent: "#d4a017", light: "#ffd970", alt: "#a67cff" },
  { id: "jade", name: "Jade Dragon", accent: "#00a676", light: "#5fe0b0", alt: "#f6c453" },
  { id: "lunar", name: "Lunar", accent: "#6e86ff", light: "#c3ceff", alt: "#ffd6a0" },
  { id: "vaporwave", name: "Vaporwave", accent: "#9d4edd", light: "#d4a5ff", alt: "#5effc3" },
  { id: "sakura", name: "Sakura Dusk", accent: "#f0588a", light: "#ffb0c8", alt: "#ffc86b" },
];

export const colorById = (id: string) => COLORS.find((c) => c.id === id) ?? COLORS.find((c) => c.id === "lunar")!;

const palettes = new Map<string, Palette>();

/** The palette an overlay effect draws with. Cached, so it's stable across renders. */
export function paletteFor(id: string): Palette {
  let p = palettes.get(id);
  if (!p) {
    const c = colorById(id);
    const n = parseInt(c.accent.slice(1), 16);
    p = { accent: c.accent, light: c.light, alt: c.alt, glow: `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},0.8)` };
    palettes.set(id, p);
  }
  return p;
}
