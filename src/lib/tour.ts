import type { AppSettings, DeveloperMode } from "../stores/appStore";
import { finishCode, spokenCode } from "./devmode";
import { isMicMessage, micReason } from "./diagnostics";
import { PRESETS, providerHost } from "./enhance";
import { pasteLastConflict } from "./history";
import { normalizeVocabulary } from "./vocabulary";

/** The tour's small decisions, kept pure so a reopened tour is tested against configured settings. */

/**
 * Adds what was typed in the tour's word box (commas separate several) to the
 * dictionary. Never reorders or drops what is already there; a word already in
 * it (any capitalization) is reported, not added twice.
 */
export function addWords(vocabulary: string[], typed: string): { next: string[]; added: string[]; already: string[] } {
  const have = new Set(vocabulary.map((w) => w.trim().toLowerCase()));
  const added: string[] = [];
  const already: string[] = [];
  for (const word of normalizeVocabulary(typed.split(","))) {
    if (have.has(word.toLowerCase())) already.push(word);
    else {
      have.add(word.toLowerCase());
      added.push(word);
    }
  }
  return { next: added.length ? [...vocabulary, ...added] : vocabulary, added, already };
}

const collapse = (t: string) => t.replace(/\s+/g, " ").trim();

/**
 * The sentence Try it heard, kept in memory only (never written to disk), so the
 * cleanup card can offer to clean up the user's own words. Gone when Voki quits.
 */
let tryText: string | null = null;
export function rememberTryText(text: string | null | undefined): void {
  tryText = collapse(text ?? "") || null;
}
export function lastTryText(): string | null {
  return tryText;
}

/** A practice box received the dictation Voki reports it delivered (spacing aside). */
export function practiceLanded(box: string, delivered: string | null | undefined): boolean {
  const text = collapse(delivered ?? "");
  return !!text && collapse(box).includes(text);
}

// Word boundaries as in replacements.ts: Unicode letters, marks, digits and _, matched as a
// captured preceding character (no lookbehind: WebKit before Safari 16.4 can't compile one)
const WORD_CHAR = "[\\p{L}\\p{M}\\p{N}_]";
const NOT_WORD_CHAR = "[^\\p{L}\\p{M}\\p{N}_]";
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `word` appears in `text` as a whole word, spelled exactly (case included). */
export function hasWholeWord(text: string, word: string): boolean {
  const w = word.trim();
  if (!w) return false;
  return new RegExp(`(^|${NOT_WORD_CHAR})${escapeRe(w)}(?!${WORD_CHAR})`, "u").test(text);
}

/**
 * The words card's pass: the dictionary word a dictation that landed in the
 * practice box spells exactly, as a whole word, or null. The words added on
 * this card are the ones checked (newest first); only when none were added
 * does any word of the dictionary count.
 */
export function wordInPractice(box: string, delivered: string | null | undefined, vocabulary: string[], addedHere: string[] = []): string | null {
  if (!practiceLanded(box, delivered)) return null;
  const said = collapse(delivered ?? "");
  const mine = addedHere.filter((w) => vocabulary.includes(w));
  const words = mine.length ? [...mine].reverse() : vocabulary;
  return words.find((w) => hasWholeWord(said, w)) ?? null;
}

/**
 * Why a practice dictation couldn't start, in Try it's words: a microphone
 * problem by its kind (diagnostics.ts `micReason`), anything else as reported.
 */
export function practiceErrorNote(message: string, mac: boolean): string {
  if (!isMicMessage(message)) return message || "That didn't work. Try again.";
  switch (micReason(message)) {
    case "micMissing":
      return "Voki couldn't find a microphone. Plug one in or pick another in Settings → Recording, then try again.";
    case "micBlocked":
      return mac
        ? "macOS is blocking Voki from the microphone. Turn on Voki under Privacy & Security → Microphone, then try again."
        : "Windows is blocking microphone access for desktop apps. Turn it on in Windows privacy settings, then try again.";
    case "micBusy":
      return "Another app is holding the microphone. Close it or pick another microphone, then try again.";
    default:
      return "Voki can't use this microphone. Pick another in Settings → Recording, then try again.";
  }
}

/**
 * The Developer mode card's result: what a dictation becomes in a code editor,
 * with the same functions the pipeline uses (spokenCode, then finishCode), and
 * an honest label (Voki's own window isn't a code editor, so "editors" never
 * applies in it; "everywhere" already did).
 */
export function codePreview(said: string, mode: DeveloperMode, vocabulary: string[] = []): { code: string; label: string } {
  const code = finishCode(spokenCode(said), { terminal: false, vocabulary });
  const label =
    mode === "everywhere"
      ? "Developer mode is on everywhere, so it was pasted as code"
      : mode === "editors"
        ? "In a code editor this becomes"
        : "With Developer mode on, in a code editor this becomes";
  return { code, label };
}

/**
 * The keys the transform card offers when none are set. On macOS ⌘⌥Space is
 * Finder search and ⌃⌥Space switches the input source, so it's ⌃⌥⇧Space there.
 */
export function transformSuggestion(mac: boolean): { hotkey: string; label: string } {
  return mac ? { hotkey: "Ctrl+Alt+Shift+Space", label: "⌃⌥⇧Space" } : { hotkey: "Ctrl+Alt+Space", label: "Ctrl+Alt+Space" };
}

/**
 * The transform card's pass: the text box now holds the text Voki reports it
 * delivered (spacing aside), and that is no longer the sample.
 */
export function transformLanded(box: string, delivered: string | null | undefined, sample: string): boolean {
  const text = collapse(delivered ?? "");
  if (!text || collapse(box) === collapse(sample)) return false;
  return collapse(box).includes(text);
}

/**
 * The suggestion to offer, or null: only while no transform hotkey is set and
 * the keys aren't another Voki hotkey (the same rules as Settings).
 */
export function offerTransformKeys(
  s: Pick<AppSettings, "hotkey" | "transformHotkey" | "pasteLastHotkey" | "pasteOriginalHotkey">,
  mac: boolean,
): { hotkey: string; label: string } | null {
  if (s.transformHotkey?.trim()) return null;
  const suggestion = transformSuggestion(mac);
  return pasteLastConflict(suggestion.hotkey, s.hotkey, s.pasteLastHotkey ?? "", s.pasteOriginalHotkey ?? "") ? null : suggestion;
}

/** "Ollama", "OpenAI", or the service's host, for "Using …". */
export function aiServiceName(p: AppSettings["aiProvider"]): string {
  if (p.preset !== "custom" && PRESETS[p.preset]) return PRESETS[p.preset].label;
  return providerHost(p.baseUrl) ?? "your AI service";
}

/**
 * The provider for a detected Ollama or LM Studio, with its first model, or
 * null when it has no models yet. Ollama and LM Studio are never given a key.
 */
export function localProvider(found: { preset: "ollama" | "lmstudio"; models: string[] }): AppSettings["aiProvider"] | null {
  const model = found.models[0];
  if (!model) return null;
  return { preset: found.preset, baseUrl: PRESETS[found.preset].baseUrl, model, apiKey: "" };
}
