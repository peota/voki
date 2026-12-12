import type { AiMode, AppSettings } from "../stores/appStore";
import { aiReady } from "./enhance";

/**
 * The features the first-run tour shows, one card each, and later What's New and hints.
 * Every card is a live try (src/components/tour/cards). Esc and paste-last are taught
 * in Try it's success state, not here.
 */
export type FeatureId = "words" | "cleanup" | "developer" | "transform";

export interface FeatureContext {
  mac: boolean;
  /** The running app's version. */
  version: string;
}

export interface Feature {
  id: FeatureId;
  /** The version that introduced it, for What's New. */
  since: string;
  /** A plain statement. */
  title: string;
  /** One sentence. */
  summary: string;
  /** False where the platform lacks the feature; the tour never shows it there. */
  available(ctx: FeatureContext): boolean;
  /** Already set up with these settings, so a reopened tour shows the current state. */
  done(s: AppSettings): boolean;
  /** The tour shows the card only while this holds (computed again as settings change). */
  shownWhen?(s: AppSettings): boolean;
}

// Every feature exists on both platforms today; `available` is where a platform limit would go
const everywhere = () => true;

/** In tour order: it starts with your own words and ends on changing text by voice. */
export const FEATURES: Feature[] = [
  {
    id: "words",
    since: "1.1.0",
    title: "Add the names and terms you use",
    summary: "Words in your dictionary are spelled the way you write them: people, products, jargon.",
    available: everywhere,
    done: (s) => s.vocabulary.length > 0,
  },
  {
    id: "cleanup",
    since: "1.1.0",
    title: "Let AI tidy what you say",
    summary: "Before Voki pastes, an AI model takes out the ums and fixes the punctuation.",
    available: everywhere,
    done: (s) => s.aiMode !== "literal" && aiReady(s),
  },
  {
    id: "developer",
    since: "1.1.0",
    title: "Dictating code",
    summary: "Developer mode turns spoken symbols into code and leaves off the period a sentence would get.",
    available: everywhere,
    done: (s) => s.developerMode !== "off" || s.appRules.length > 0,
  },
  {
    id: "transform",
    since: "1.1.0",
    title: "Change selected text by voice",
    summary: "In any app, select text, hold your keys and say what to change, like “make it polite”.",
    available: everywhere,
    done: (s) => !!s.transformHotkey && aiReady(s),
    // It runs on the AI model: without one the tour ends on cleanup, and it appears once one is set up there
    shownWhen: (s) => aiReady(s),
  },
];

/**
 * The tour's cards for these settings, in order: the features this platform has
 * and whose `shownWhen` holds now. Computed on every render, so setting up AI on
 * the cleanup card adds the transform card (and the count) at once.
 */
export function tourFeatures(ctx: FeatureContext, s: AppSettings): Feature[] {
  return FEATURES.filter((f) => f.available(ctx) && (f.shownWhen?.(s) ?? true));
}

/**
 * Features added after `from`, the version updated from (What's New).
 * With no known previous version (a fresh install, or an update from before versions were
 * recorded) nothing counts as new: returns [].
 */
export function featuresSince(from: string | undefined, ctx: FeatureContext): Feature[] {
  if (!from || !/^v?\d+(\.\d+)*/i.test(from.trim())) return [];
  // Newer than the old version, and already in this one
  return FEATURES.filter((f) => f.available(ctx)).filter((f) => compareVersions(f.since, from) > 0 && compareVersions(f.since, ctx.version) <= 0);
}

/** Orders "1.10.0" after "1.9.0"; a missing part counts as 0, a leading "v" and a "-beta" suffix are ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split(/[-+]/)[0]
      .split(".")
      .map((n) => parseInt(n, 10) || 0);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The cleanup card's example: one spoken sentence as each AI mode would paste it. */
const CLEANUP_EXAMPLES: Record<AiMode, string> = {
  literal: "so um I think we should uh ship it monday after the the review",
  light: "So I think we should ship it Monday, after the review.",
  rewrite: "Let's ship on Monday, once the review is done.",
};

export function cleanupExample(mode: AiMode): string {
  return CLEANUP_EXAMPLES[mode] ?? CLEANUP_EXAMPLES.literal;
}
