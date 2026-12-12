import { log } from "./logger";
import { applyReplacements } from "./replacements";
import { buildMessages, chat as llmChat, checkOutput, cleanOutput, enhanceOptions, providerProblem, temperatureFor, type ChatFn } from "./enhance";
import type { AiMode, AppSettings } from "../stores/appStore";
import { finishCode, spokenCode } from "./devmode";
import { developerOn } from "./profiles";

/** What the AI is doing, for the overlay. */
export type AiTask = "polishing" | "translating";

export interface PostProcessOptions {
  chat?: ChatFn;
  /** Called with the task before the AI request and null after it. */
  onAi?: (task: AiTask | null) => void;
  /** The dictation's language code, for the cleanup instructions. */
  language?: string;
  /** Dictating into a terminal (Developer mode keeps it to one line). */
  terminal?: boolean;
}

export interface PostProcessResult {
  /** What to deliver. */
  text: string;
  /** The text after replacement rules, before any AI: what Literal mode delivers. */
  original: string;
  translated: boolean;
  /** The AI cleanup applied, or null. */
  enhanced: Exclude<AiMode, "literal"> | null;
  /** Why the AI result wasn't used (the original was delivered), or null. */
  aiError: string | null;
  /** AI was wanted but the provider isn't set up (no request made), or null. */
  aiSkipped: string | null;
  /** The language the text was translated into, or null. */
  translatedTo: string | null;
}

/**
 * What happens to a transcript before it is delivered: replacement rules (they
 * are written in the dictation language), then at most one AI request for the
 * cleanup and the translation together. Any AI failure delivers the original.
 * Shared by the overlay and History → Retry, so both deliver the same text.
 */
export async function postProcess(
  raw: string,
  s: AppSettings,
  { chat = llmChat, onAi, language, terminal = false }: PostProcessOptions = {},
): Promise<PostProcessResult> {
  let replaced = raw;
  try {
    replaced = applyReplacements(raw, s.replacements ?? []);
  } catch (err: any) {
    // A rule must never cost the dictation
    log.error("Pipeline", "Replacement rules failed, using the transcript as is:", err?.message || String(err));
  }
  // Developer mode: spoken symbols and case commands, before any AI sees the text
  const dev = developerOn(s);
  const coded = dev ? spokenCode(replaced) : replaced;
  const finish = (t: string) => (dev ? finishCode(t, { terminal, vocabulary: s.vocabulary }) : t);
  // Rules may remove everything (filler words): nothing to deliver
  const text = coded.trim() ? coded : "";
  const delivered = finish(text);
  const plain: PostProcessResult = { text: delivered, original: delivered, translated: false, enhanced: null, aiError: null, aiSkipped: null, translatedTo: null };

  const options = text ? enhanceOptions(s, language) : null;
  if (!options) return plain;
  const problem = providerProblem(s.aiProvider);
  if (problem) {
    // Dictation goes on without AI; the overlay says so and Settings says what's missing
    log.debug("Pipeline", "AI provider not set up, skipping:", problem);
    return { ...plain, aiSkipped: problem };
  }

  onAi?.(options.translateTo ? "translating" : "polishing");
  try {
    const reply = await chat(s.aiProvider, buildMessages(text, options), temperatureFor(options));
    const out = finish(cleanOutput(reply, text));
    const rejected = checkOutput(delivered, out, options);
    if (rejected) {
      log.warn("Pipeline", `${rejected}; delivering the original`);
      return { ...plain, aiError: rejected };
    }
    return {
      text: out,
      original: delivered,
      translated: options.translateTo !== null,
      enhanced: options.mode === "literal" ? null : options.mode,
      aiError: null,
      aiSkipped: null,
      translatedTo: options.translateTo,
    };
  } catch (err: any) {
    const message = err?.message || String(err);
    log.error("Pipeline", "AI request failed, delivering the original:", message);
    return { ...plain, aiError: message };
  } finally {
    onAi?.(null);
  }
}
