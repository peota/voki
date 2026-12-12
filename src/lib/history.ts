import type { WhisperModelInfo } from "./stt";

/** A dictation in history (`history_list`), as Rust serializes it. */
export interface HistoryEntry {
  id: string;
  /** Epoch ms. */
  createdAt: number;
  /** What was delivered. */
  text: string;
  /** The transcript before replacement rules, AI and translation. */
  raw: string;
  /** After replacement rules, before AI cleanup and translation (= text without AI). */
  original: string;
  /** The AI cleanup applied, if any. */
  enhanced: "light" | "rewrite" | null;
  engine: "local" | "cloud";
  model: string | null;
  language: string;
  translated: boolean;
  /** The language it was translated into (entries since translation recorded it). */
  targetLanguage?: string | null;
  /** The app it went to, when known. */
  app?: string | null;
  /** That app's id ("code.exe"), for its rule when retrying. */
  appId?: string | null;
  /** Why AI cleanup, translation or a change didn't happen, when it didn't. */
  note?: string | null;
  /** "transform": a change to selected text (original = the selection, raw = the instruction). */
  kind?: "transform" | null;
  durationMs: number;
  /** Its audio is still in memory, so it can be retried. */
  hasAudio: boolean;
}

/** Tuned for one language: only a step up for that language. */
const LANGUAGE_MODELS: Record<string, string> = { "ivrit-turbo": "he" };

/**
 * The model History → Retry suggests: the next larger downloaded one (the
 * catalog is ordered by size), else the same one, else any downloaded one.
 */
export function defaultRetryModel(models: WhisperModelInfo[], current: string | null, language: string): string | null {
  const usable = models.filter((m) => m.downloaded && (!LANGUAGE_MODELS[m.id] || LANGUAGE_MODELS[m.id] === language));
  const at = models.findIndex((m) => m.id === current);
  if (at >= 0) {
    const larger = usable.find((m) => models.indexOf(m) > at);
    if (larger) return larger.id;
    if (usable.some((m) => m.id === current)) return current;
  }
  return usable[0]?.id ?? models.find((m) => m.downloaded)?.id ?? null;
}

const KEY_ALIASES: Record<string, string> = { control: "ctrl", option: "alt", cmd: "meta", command: "meta", super: "meta" };

function hotkeyParts(hotkey: string): string {
  return hotkey
    .split("+")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
    .map((p) => KEY_ALIASES[p] ?? p)
    .sort()
    .join("+");
}

export function hotkeysEqual(a: string, b: string): boolean {
  return hotkeyParts(a) === hotkeyParts(b);
}

export const AUTO_PASTE_TOGGLE = "Alt+Shift+V";

/** Why this extra hotkey (paste-last, paste-original, transform) can't be used, or null. */
export function pasteLastConflict(value: string, dictationHotkey: string, ...otherHotkeys: string[]): string | null {
  if (!value.trim()) return null;
  if (hotkeysEqual(value, dictationHotkey)) return "That's already the dictation hotkey.";
  if (hotkeysEqual(value, AUTO_PASTE_TOGGLE)) return `${AUTO_PASTE_TOGGLE} already turns auto-paste on and off.`;
  if (otherHotkeys.some((o) => o.trim() && hotkeysEqual(value, o))) return "That hotkey is already used here.";
  return null;
}
