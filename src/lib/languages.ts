/**
 * The languages a user speaks (Settings → Speech) and how each dictation's
 * language is chosen. Rust decides the language at hotkey press
 * (`language.rs`); this module holds the settings logic and Deepgram's limits.
 */

export type LanguageMode = "fixed" | "detect" | "keyboard";

/**
 * Deepgram Nova-3 monolingual languages (base codes), from
 * https://developers.deepgram.com/docs/models-languages-overview (read 2026-12-11).
 */
export const DEEPGRAM_MONO = new Set(
  (
    "ab ady af ak sq am ar hy as az eu be bn brx bs bg ca ckb zh hr cs da dv nl mhr en et fi fr gl ka de el gu ha he " +
    "hi hu is id it ja kbd kab kln kn ks kk rw kok ko ky lv lt lg luo mk ms ml mr mn ne kmr no or ps fa pl pt pa ro ru " +
    "sat sr sd si sk sl nr es sw sv tl dav ta te th tn tr uk ur ug uz ve vi cy fy yo zu"
  ).split(" "),
);

/**
 * Languages Nova-3 `language=multi` (code-switching) covers, from
 * https://developers.deepgram.com/docs/nova-3-language-prompting (read 2026-12-11).
 */
export const DEEPGRAM_MULTI = new Set(
  (
    "af ar be bn bs bg ca zh hr cs da nl en et fi fr gl de el gu he hi hu id it ja kn ko lv lt mk ms mr no fa pl pt " +
    "ro ru sr sk sl es sv tl ta te th tr uk vi xh zu"
  ).split(" "),
);

let displayNames: Intl.DisplayNames | null = null;

/** "he" → "Hebrew". */
export function languageName(code: string): string {
  try {
    displayNames ??= new Intl.DisplayNames(["en"], { type: "language" });
    return displayNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/** Lowercased, trimmed, duplicates dropped (first wins); never empty. */
export function normalizeLanguages(codes: unknown, fallback = "en"): string[] {
  const out: string[] = [];
  if (Array.isArray(codes)) {
    for (const c of codes) {
      const code = typeof c === "string" ? c.trim().toLowerCase() : "";
      if (code && !out.includes(code)) out.push(code);
    }
  }
  return out.length ? out : [fallback];
}

/** Languages on this computer that aren't mine yet and that I haven't hidden. */
export function languageSuggestions(system: string[], mine: string[], hidden: string[] = []): string[] {
  return system.filter((code, i) => !mine.includes(code) && !hidden.includes(code) && system.indexOf(code) === i);
}

/** A new install's languages: the computer's, at most 3 (the first is the main one). */
export function firstRunLanguages(system: string[]): string[] | null {
  const found = normalizeLanguages(system.slice(0, 3), "");
  return found[0] ? found : null;
}

export interface StarterModel {
  id: string;
  name: string;
  size: string;
  why: string;
}

const LARGE_TURBO: StarterModel = { id: "large-v3-turbo", name: "Large v3 Turbo", size: "574 MB", why: "Accurate in every language" };
const HEBREW_TURBO: StarterModel = { id: "ivrit-turbo", name: "Hebrew Turbo", size: "1.6 GB", why: "The most accurate for Hebrew" };

/**
 * The model onboarding downloads: Hebrew Turbo when Hebrew is the main
 * language, else Large v3 Turbo. `smaller` is offered when the first is a big download.
 */
export function starterModel(languages: string[]): { model: StarterModel; smaller: StarterModel | null } {
  return languages[0] === "he" ? { model: HEBREW_TURBO, smaller: LARGE_TURBO } : { model: LARGE_TURBO, smaller: null };
}

/** Models made for one language, by model id. */
const SINGLE_LANGUAGE_MODELS: Record<string, string> = { "ivrit-turbo": "he" };

/**
 * The models worth listing: one made for a single language only when that
 * language is mine, unless it is downloaded or in use (so it can still be seen and deleted).
 */
export function modelsForLanguages<M extends { id: string; downloaded: boolean }>(models: M[], languages: string[], inUse: string[] = []): M[] {
  return models.filter((m) => {
    const only = SINGLE_LANGUAGE_MODELS[m.id];
    return !only || languages.includes(only) || m.downloaded || inUse.includes(m.id);
  });
}

export interface LanguageSettings {
  languages: string[];
  languageMode: LanguageMode;
  /** Kept equal to `languages[0]` for older readers and builds. */
  language: string;
}

/** Settings saved before Phase 3 have one `language`: that becomes the only one, mode fixed. */
export function migrateLanguageSettings(saved: {
  language?: unknown;
  languages?: unknown;
  languageMode?: unknown;
}): LanguageSettings {
  const legacy = typeof saved.language === "string" && saved.language ? saved.language : "en";
  const languages = normalizeLanguages(saved.languages ?? [legacy], legacy);
  const mode = saved.languageMode;
  const languageMode: LanguageMode = mode === "detect" || mode === "keyboard" ? mode : "fixed";
  return { languages, languageMode, language: languages[0] };
}

/** What a Deepgram connection is opened with. */
export interface DeepgramPlan {
  /** A language code, or "multi" for code-switching. */
  language: string;
  /** `language_hint` values (multi only). */
  hints: string[];
  /** Why Deepgram can't do what the settings ask, for Settings and the overlay. */
  note?: string;
}

const names = (codes: string[]) => codes.map(languageName).join(", ");

/**
 * The Deepgram connection for these settings. `resolved` is the language Rust
 * chose at hotkey press (null = detect). Detect uses `multi` only when every
 * configured language is in it; anything Deepgram lacks falls back to the
 * main language, with a note.
 */
export function deepgramPlan(languages: string[], mode: LanguageMode, resolved: string | null = null): DeepgramPlan {
  const langs = normalizeLanguages(languages);
  const main = langs[0];
  if (mode === "detect" && langs.length > 1) {
    const missing = langs.filter((l) => !DEEPGRAM_MULTI.has(l));
    if (missing.length === 0) return { language: "multi", hints: langs };
    return {
      language: main,
      hints: [],
      note: `The cloud engine can't detect ${names(missing)} among your languages, so it always uses ${languageName(main)}. Use the local engine to detect.`,
    };
  }
  const wanted = resolved && langs.includes(resolved) ? resolved : main;
  if (DEEPGRAM_MONO.has(wanted)) return { language: wanted, hints: [] };
  return {
    language: DEEPGRAM_MONO.has(main) ? main : wanted,
    hints: [],
    note: `The cloud engine doesn't support ${languageName(wanted)}.`,
  };
}

/** The language decision Rust made at hotkey press (`recording-start`). */
export interface StartLanguage {
  /** null = detect among my languages after recording. */
  language: string | null;
  hint: string;
  keyboardLanguage: string | null;
  notice: { kind: "keyboardUnknown" } | { kind: "keyboardNotMine"; layout: string } | null;
}

/** The overlay's message for a keyboard-layout fallback. */
export function languageNoticeMessage(notice: StartLanguage["notice"], used: string): string | null {
  if (!notice) return null;
  return notice.kind === "keyboardUnknown"
    ? `Keyboard layout not detected. Using ${languageName(used)}`
    : `${languageName(notice.layout)} isn't one of your languages. Using ${languageName(used)}`;
}

/** A language's name in itself ("עברית" for he), or "" when unknown. */
export function nativeName(code: string): string {
  try {
    return new Intl.DisplayNames([code], { type: "language" }).of(code) ?? "";
  } catch {
    return "";
  }
}

/** "Hebrew or English", "Hebrew, English or Arabic". */
export function languageList(codes: string[], joiner = "or"): string {
  const n = codes.map(languageName);
  return n.length <= 1 ? n.join("") : `${n.slice(0, -1).join(", ")} ${joiner} ${n[n.length - 1]}`;
}

/**
 * The language a typed name means: an exact code or name (English or native),
 * else the only one whose name starts with it. Null when none or ambiguous.
 */
export function findLanguage(query: string, codes: string[]): string | null {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return null;
  const names = codes.map((code) => ({ code, names: [code, languageName(code), nativeName(code)].map((n) => n.toLocaleLowerCase()).filter(Boolean) }));
  const exact = names.find((l) => l.names.includes(q));
  if (exact) return exact.code;
  const prefix = names.filter((l) => l.names.some((n) => n.startsWith(q)));
  return prefix.length === 1 ? prefix[0].code : null;
}
