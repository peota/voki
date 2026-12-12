/**
 * Text replacement rules (Settings → Dictionary): "btw" → "by the way".
 *
 * Whole words only, case-insensitive, Unicode-aware (a Hebrew word with a
 * prefix letter is a different word), the longest trigger wins, and it is a
 * single pass: a replacement's output is never matched again.
 */
export interface ReplacementRule {
  from: string;
  /** May contain `\n` for a line break. Empty removes the word. */
  to: string;
}

/** A letter, digit, combining mark (niqqud) or underscore: part of a word. */
const WORD_CHAR = "[\\p{L}\\p{M}\\p{N}_]";
const NOT_WORD_CHAR = "[^\\p{L}\\p{M}\\p{N}_]";

function collapseSpaces(s: string): string {
  return s.trim().replace(/\s+/g, " ");
}

function lookupKey(s: string): string {
  return collapseSpaces(s).toLowerCase();
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

export function applyReplacements(text: string, rules: ReplacementRule[]): string {
  // Lookup by lowercase; the pattern uses the trigger as typed, since some
  // lowercase forms (İ → i̇) no longer match the original under the i flag
  const byKey = new Map<string, { trigger: string; to: string }>();
  for (const rule of rules) {
    const trigger = collapseSpaces(rule.from ?? "");
    const key = trigger.toLowerCase();
    if (trigger && !byKey.has(key)) byKey.set(key, { trigger, to: (rule.to ?? "").replace(/\\n/g, "\n") });
  }
  if (byKey.size === 0 || !text) return text;

  const alternatives = [...byKey.values()]
    .map((r) => r.trigger)
    .sort((a, b) => b.length - a.length)
    .map((t) => escapeRegex(t).replace(/ /g, "\\s+"));
  // The character before the word is matched and put back (no lookbehind:
  // older WebKit, e.g. macOS 10.15, can't compile one)
  const re = new RegExp(`(^|${NOT_WORD_CHAR})(${alternatives.join("|")})(?!${WORD_CHAR})`, "giu");

  let removedAtStart = false;
  const out = text.replace(re, (match: string, before: string, word: string, offset: number) => {
    const rule = byKey.get(lookupKey(word));
    if (!rule) return match;
    if (rule.to !== "") return before + rule.to;
    // Removing a word: take the space before it with it ("so um I" → "so I")
    if (before === " " || before === "\t") return "";
    if (offset === 0 && before === "") removedAtStart = true;
    return before;
  });
  // A word removed at the very start leaves the space that followed it
  return removedAtStart ? out.replace(/^[ \t]+/, "") : out;
}
