/**
 * Personal vocabulary (Settings → Dictionary): names and jargon the engines
 * should spell the user's way. Whisper gets them as a prompt (built in Rust,
 * `whisper_prompt`), Deepgram as `keyterm` parameters.
 */

/** Deepgram's keyterm prompting takes up to about 100 terms. */
export const MAX_KEYTERMS = 100;

/** Trimmed, inner spaces collapsed, blanks dropped, case-insensitive duplicates dropped (first wins). */
export function normalizeVocabulary(terms: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of terms) {
    const term = (raw ?? "").trim().replace(/\s+/g, " ");
    const key = term.toLowerCase();
    if (!term || seen.has(key)) continue;
    seen.add(key);
    out.push(term);
  }
  return out;
}

export function deepgramKeyterms(terms: string[]): string[] {
  return normalizeVocabulary(terms).slice(0, MAX_KEYTERMS);
}

export interface ConnectionConfig {
  apiKey: string;
  language: string;
  encoding: "webm-opus" | "linear16";
  keyterms: string[];
  /** `language_hint`s (language "multi"). */
  hints?: string[];
}

/** Two configs with the same key can share a pre-warmed Deepgram socket. */
export function connectionKey(c: ConnectionConfig): string {
  return JSON.stringify([c.apiKey, c.language, c.encoding, c.keyterms, c.hints ?? []]);
}
