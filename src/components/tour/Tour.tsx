import { useCallback, useEffect, useRef, useState } from "react";
import type { Feature, FeatureId } from "../../lib/features";
import type { AppSettings } from "../../stores/appStore";
import { CleanupCard } from "./cards/CleanupCard";
import { DeveloperCard } from "./cards/DeveloperCard";
import { TransformCard } from "./cards/TransformCard";
import { WordsCard } from "./cards/WordsCard";
import { FOCUS_RING, GHOST, LINK, PRIMARY, type CardProps, type TourTab } from "./parts";

export type { CardProps, TourTab } from "./parts";

/** One card per feature. What's New will show the same cards for a different list. */
export const CARDS: Record<FeatureId, (props: CardProps) => React.ReactElement> = {
  words: WordsCard,
  cleanup: CleanupCard,
  developer: DeveloperCard,
  transform: TransformCard,
};

/** Where a card that isn't in this tour lives in Settings (a jump to it opens that tab). */
const TAB_OF: Partial<Record<FeatureId, TourTab>> = { cleanup: "ai", transform: "ai", developer: "apps" };

/** The cross-fade between cards. */
const FADE_MS = 150;

const reducedMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Enter in these does their own thing (types, adds, presses), never Next. */
const OWN_ENTER = "input, textarea, select, button, a[href], [role='textbox'], [role='radio'], [contenteditable='true']";

interface TourProps {
  /**
   * The cards to show, in order: tourFeatures(ctx, settings), computed again on
   * every render, so the list (and the count) follows the settings made here.
   */
  features: Feature[];
  settings: AppSettings;
  onUpdate: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
  /** Finish or Skip tour. The tour has already set `tourSeen`. */
  onFinish: () => void;
  /**
   * A card's "Settings → AI" / "Settings → Apps": the tour sets `tourSeen`, then
   * this opens the tab (the caller closes the tour). Without it those are plain words.
   */
  onOpenTab?: (tab: TourTab) => void;
  /** Back on the first card (onboarding: back to Try it). Without it the first card has no Back. */
  onBack?: () => void;
  /** The card to open on (the preview, or a hint pointing at one feature). */
  start?: FeatureId;
}

/**
 * The feature tour: one card at a time, each a live try of the feature with one
 * control that really sets it. Settings apply as they're made, so leaving
 * halfway keeps them; ending the tour any way records `tourSeen`.
 * Enter = Next; Esc is never handled (it's the dictation cancel key).
 */
export function Tour({ features, settings, onUpdate, onFinish, onOpenTab, onBack, start }: TourProps) {
  // The card shown, by id: the list can grow while it's open (AI set up adds a card)
  const [currentId, setCurrentId] = useState<FeatureId | undefined>(() => (features.some((f) => f.id === start) ? start : features[0]?.id));
  const found = features.findIndex((f) => f.id === currentId);
  const index = Math.max(0, found);
  // The card fading out, shown under the new one for FADE_MS
  const [leaving, setLeaving] = useState<FeatureId | null>(null);
  const currentRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const count = features.length;
  const last = index === count - 1;
  const shownId = features[index]?.id;

  const go = useCallback(
    (to: number) => {
      if (to === index || to < 0 || to >= count) return;
      setLeaving(reducedMotion() ? null : (shownId ?? null));
      setCurrentId(features[to].id);
    },
    [index, count, features, shownId],
  );

  useEffect(() => {
    if (leaving === null) return;
    const t = setTimeout(() => setLeaving(null), FADE_MS);
    return () => clearTimeout(t);
  }, [leaving, shownId]);

  // Each card starts at the top, with focus on its title
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
    currentRef.current?.querySelector<HTMLElement>("[data-tour-title]")?.focus({ preventScroll: true });
  }, [shownId]);

  const finish = useCallback(() => {
    onUpdate("tourSeen", true);
    onFinish();
  }, [onUpdate, onFinish]);

  const next = useCallback(() => (last ? finish() : go(index + 1)), [last, finish, go, index]);

  const openTab = onOpenTab
    ? (tab: TourTab) => {
        onUpdate("tourSeen", true);
        onOpenTab(tab);
      }
    : undefined;

  const goTo = (id: FeatureId) => {
    const at = features.findIndex((f) => f.id === id);
    if (at >= 0) go(at);
    else if (TAB_OF[id] && openTab) openTab(TAB_OF[id]);
  };

  // Enter = Next, unless the focused control has its own use for Enter
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.defaultPrevented || e.isComposing || e.repeat) return;
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (e.target instanceof Element && e.target.closest(OWN_ENTER)) return;
      e.preventDefault();
      next();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next]);

  if (!count) return null;

  const renderCard = (feature: Feature) => {
    const Card = CARDS[feature.id];
    return <Card feature={feature} settings={settings} onUpdate={onUpdate} onGoTo={goTo} onOpenTab={openTab} />;
  };
  const leavingFeature = leaving !== null && leaving !== shownId ? features.find((f) => f.id === leaving) : undefined;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div ref={scrollRef} className="flex-1 overflow-y-auto">
        <section aria-label="Quick tour" className="w-full max-w-[460px] mx-auto px-6 pt-4 pb-10">
          <nav aria-label="Tour cards" className="flex items-center justify-between gap-3 h-6 mb-6">
            <div className="flex items-center gap-3 text-xs text-zinc-400 tabular-nums">
              <ol className="flex">
                {features.map((f, i) => (
                  <li key={f.id}>
                    <button
                      type="button"
                      onClick={() => go(i)}
                      aria-label={`${i + 1} of ${count}: ${f.title}`}
                      aria-current={i === index ? "step" : undefined}
                      className={`group grid place-items-center h-6 px-[3px] rounded ${FOCUS_RING}`}
                    >
                      <i
                        aria-hidden
                        className={`block w-[18px] h-1 rounded-sm transition-colors duration-150 ${
                          i === index ? "bg-accent-light" : i < index ? "bg-accent-light/45 group-hover:bg-accent-light/70" : "bg-zinc-700 group-hover:bg-zinc-500"
                        }`}
                      />
                    </button>
                  </li>
                ))}
              </ol>
              <span>
                Quick tour · {index + 1} of {count}
              </span>
            </div>
            <button type="button" onClick={finish} className={LINK}>
              Skip tour
            </button>
          </nav>

          {/* One list, keyed by card, so the card fading out keeps its state instead of mounting again */}
          <div className="grid">
            {(leavingFeature ? [leavingFeature, features[index]] : [features[index]]).map((f) =>
              f.id === shownId ? (
                <div key={f.id} ref={currentRef} className="tour-in [grid-area:1/1] min-w-0">
                  {renderCard(f)}
                </div>
              ) : (
                <div key={f.id} aria-hidden inert className="tour-out [grid-area:1/1] min-w-0 pointer-events-none">
                  {renderCard(f)}
                </div>
              ),
            )}
          </div>
        </section>
      </div>

      <footer className="shrink-0 border-t border-white/[0.06] bg-dark-base">
        <div className="w-full max-w-[460px] mx-auto px-6 py-4 flex items-center justify-between gap-3">
          {index > 0 || onBack ? (
            <button type="button" onClick={() => (index > 0 ? go(index - 1) : onBack?.())} className={`${GHOST} -ml-4`}>
              Back
            </button>
          ) : (
            <span />
          )}
          <button type="button" onClick={next} className={PRIMARY}>
            {last ? "Finish" : "Next"}
          </button>
        </div>
      </footer>
    </div>
  );
}
