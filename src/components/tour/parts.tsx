import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { IconCheck } from "@tabler/icons-react";
import type { DictationReport } from "../../lib/diagnostics";
import type { Feature, FeatureId } from "../../lib/features";
import { practiceErrorNote } from "../../lib/tour";
import type { AppSettings } from "../../stores/appStore";

/** Shared pieces of the tour's cards, in Try it's visual language (TestDictation.tsx). */

/** A Settings tab a card can send the user to (ending the tour). */
export type TourTab = "ai" | "apps";

export interface CardProps {
  feature: Feature;
  settings: AppSettings;
  onUpdate: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
  /** Shows another card of the tour (or Settings, when that card isn't in this tour). */
  onGoTo: (id: FeatureId) => void;
  /** Ends the tour and opens a Settings tab. Absent where the tour can't (links become plain words). */
  onOpenTab?: (tab: TourTab) => void;
}

export const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);
export const PASTE_KEYS = IS_MAC ? "⌘V" : "Ctrl+V";
/** A pasted dictation gets this long to reach the practice box (Try it uses the same). */
const PASTE_WAIT_MS = 3_000;

export const FOCUS_RING = "outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70";
export const SOFT = `h-8 shrink-0 inline-flex items-center px-3 rounded-md text-xs font-medium text-accent-light bg-accent/[0.12] hover:bg-accent/[0.2] hover:text-white transition-colors disabled:opacity-50 disabled:pointer-events-none ${FOCUS_RING}`;
export const LINK = `rounded text-xs text-zinc-300 underline decoration-white/25 underline-offset-2 hover:text-white hover:decoration-white/60 transition-colors ${FOCUS_RING}`;
export const GHOST = `h-10 shrink-0 px-4 rounded-lg text-sm font-medium text-zinc-300 hover:text-white hover:bg-white/[0.05] transition-colors ${FOCUS_RING}`;
export const PRIMARY = `h-10 shrink-0 px-5 rounded-lg text-sm font-semibold bg-accent-light text-zinc-950 hover:bg-white transition-colors ${FOCUS_RING} focus-visible:ring-offset-2 focus-visible:ring-offset-dark-base`;
/** A text box the user dictates or types into (Try it's box). */
export const BOX = `w-full resize-none px-3.5 py-3 rounded-[10px] border border-white/[0.08] bg-dark-surface text-sm leading-relaxed text-white placeholder:text-zinc-400 [unicode-bidi:plaintext] text-start outline-none transition-[border-color,box-shadow] duration-150 hover:border-white/[0.16] focus:border-accent/60 focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-accent)_14%,transparent)] selection:bg-accent/40`;
/** "Remove hotkey" under a picker. */
export const QUIET = `text-xs text-zinc-400 hover:text-zinc-100 shrink-0 rounded ${FOCUS_RING}`;

/**
 * One card: the title and sentence from FEATURES, then the try area. Every card
 * starts at the same height on the page; the title takes focus when the card
 * appears (Tour finds it by `data-tour-title`).
 */
export function CardFrame({ feature, children }: { feature: Feature; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-7">
      <div>
        <h2 data-tour-title tabIndex={-1} className="text-base font-semibold tracking-[-0.005em] text-white text-balance outline-none">
          {feature.title}
        </h2>
        <p className="text-[13px] leading-relaxed text-zinc-400 mt-1.5 text-pretty">{feature.summary}</p>
      </div>
      {children}
    </div>
  );
}

/** A part of the try area: its prompt (what to do), then the control. */
export function TryPart({ label, labelId, children }: { label: React.ReactNode; labelId?: string; children: React.ReactNode }) {
  return (
    <div>
      <p id={labelId} className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm font-medium text-zinc-100 mb-2.5">
        {label}
      </p>
      {children}
    </div>
  );
}

/** What a practice dictation is doing now. */
export interface Practice {
  phase: "idle" | "listening" | "working";
  /** The text of the last dictation Voki delivered here (it may still be on its way into the box). */
  delivered: string | null;
  /** The last delivery was copied, not pasted: the user pastes it. */
  copied: boolean;
  /** Why the last try didn't deliver ("Cancelled…", "Didn't catch any words…"), or null. */
  note: string | null;
}

/**
 * A real dictation (or transform) into a card's practice box. Counts only
 * dictations that started with this window in front (a dictation into another
 * app isn't the try), and reports only for those, by generation and kind.
 * A dictation moves focus into the box so the paste lands there; a transform
 * leaves focus alone (the selection is in the box already).
 */
export function usePractice(kind: "dictation" | "transform", boxRef: React.RefObject<HTMLTextAreaElement | null>): Practice {
  const [practice, setPractice] = useState<Practice>({ phase: "idle", delivered: null, copied: false, note: null });
  const kindRef = useRef(kind);
  kindRef.current = kind;

  useEffect(() => {
    const mine = new Set<number>();
    // Dictations whose start failed: the card shows recording-error's words, not the report's
    const startErrors = new Set<number>();
    let current: number | null = null;
    const isMine = (k?: string | null) => (kindRef.current === "transform" ? k === "transform" : k !== "transform");
    const subs = [
      listen<{ generation: number; kind?: "dictate" | "transform" | null }>("recording-start", (e) => {
        if (!isMine(e.payload?.kind) || !document.hasFocus()) return;
        mine.add(e.payload.generation);
        current = e.payload.generation;
        setPractice({ phase: "listening", delivered: null, copied: false, note: null });
        if (kindRef.current === "dictation") boxRef.current?.focus({ preventScroll: true });
      }),
      listen("recording-stop", () => setPractice((p) => (p.phase === "listening" ? { ...p, phase: "working" } : p))),
      listen<{ reason?: string } | null>("recording-cancel", (e) => {
        if (current === null) return;
        current = null;
        const note = e.payload?.reason === "timeout" ? "That took too long and was stopped. Try again." : "Cancelled. Nothing was pasted.";
        setPractice((p) => (p.phase === "idle" ? p : { ...p, phase: "idle", note }));
      }),
      listen<{ message: string; generation?: number; kind?: "dictate" | "transform" }>("recording-error", (e) => {
        const g = e.payload.generation;
        // A start that failed (the microphone, say) comes with no recording-start: take it when it's
        // this hook's kind and this window is in front, and its report with it
        if (g == null ? !document.hasFocus() || !isMine(e.payload.kind) : !mine.has(g) && (!document.hasFocus() || !isMine(e.payload.kind))) return;
        if (g != null) {
          mine.add(g);
          startErrors.add(g);
        }
        current = null;
        setPractice({ phase: "idle", delivered: null, copied: false, note: practiceErrorNote(e.payload.message, IS_MAC) });
      }),
      listen<DictationReport>("dictation-report", (e) => {
        const r = e.payload;
        if (!mine.has(r.generation) || (kindRef.current === "transform") !== (r.kind === "transform")) return;
        if (r.generation === current) current = null;
        // The overlay also reports a failed start; the card already shows it from recording-error
        if (r.result === "error" && startErrors.has(r.generation)) return;
        if (r.result === "delivered") {
          setPractice({ phase: "idle", delivered: r.text ?? null, copied: r.outcome === "copied" || r.outcome === "pasteUnavailable", note: null });
        } else {
          const note =
            r.result === "cancelled"
              ? "Cancelled. Nothing was pasted."
              : r.result === "empty"
                ? "Voki didn't catch any words. Try again a little closer to the microphone."
                : kindRef.current === "transform" && r.error && !/^Text not changed/i.test(r.error)
                  ? `Text not changed: ${r.error}`
                  : r.error || "That didn't work. Try again.";
          setPractice({ phase: "idle", delivered: null, copied: false, note });
        }
      }),
    ];
    return () => subs.forEach((p) => p.then((off) => off()).catch(() => {}));
  }, [boxRef]);

  return practice;
}

/**
 * The line under a practice box: how to try it, what's happening, why the last
 * try didn't work, and once it worked "✓ …" (announced).
 */
export function PracticeStatus({
  practice,
  done,
  doneText,
  waitingForPaste,
  workingText = "Turning your words into text…",
  children,
}: {
  practice: Practice;
  done: boolean;
  doneText: React.ReactNode;
  /** Delivered but not in the box yet (copied, or the paste is on its way). */
  waitingForPaste?: boolean;
  workingText?: string;
  children: React.ReactNode;
}) {
  // Delivered and pasted, but the box still hasn't got it after a moment
  const [notArrived, setNotArrived] = useState(false);
  const pending = !!waitingForPaste && !practice.copied && practice.phase === "idle";
  useEffect(() => {
    setNotArrived(false);
    if (!pending) return;
    const t = setTimeout(() => setNotArrived(true), PASTE_WAIT_MS);
    return () => clearTimeout(t);
  }, [pending, practice.delivered]);
  let key: string;
  let body: React.ReactNode;
  let tone = "text-zinc-400";
  if (done) {
    key = "done";
    tone = "text-emerald-300";
    body = (
      <>
        <IconCheck size={15} stroke={2.5} aria-hidden className="shrink-0" />
        {doneText}
      </>
    );
  } else if (practice.phase === "listening") {
    key = "listening";
    tone = "text-zinc-200";
    body = (
      <>
        <span className="try-level flex items-end gap-[3px] h-4 mr-1" aria-hidden>
          {Array.from({ length: 5 }, (_, i) => (
            <i key={i} />
          ))}
        </span>
        Listening…
      </>
    );
  } else if (practice.phase === "working") {
    key = "working";
    tone = "text-zinc-200";
    body = workingText;
  } else if (waitingForPaste && practice.copied) {
    key = "copied";
    tone = "text-zinc-200";
    body = `Copied. Press ${PASTE_KEYS} in the box to paste it.`;
  } else if (waitingForPaste && notArrived) {
    key = "missed";
    tone = "text-amber-300";
    body = "The text didn't arrive in the box. Click in the box and try again.";
  } else if (practice.note) {
    key = `note-${practice.note}`;
    tone = "text-amber-300";
    body = practice.note;
  } else {
    key = "todo";
    body = children;
  }
  return (
    <div role="status" aria-live="polite" className="min-h-6 mt-2.5">
      <p key={key} className={`try-settle flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] leading-relaxed [overflow-wrap:anywhere] ${tone}`}>
        {body}
      </p>
    </div>
  );
}

/**
 * "Settings → AI": a link that leaves the tour for that tab and says so, or
 * plain words where the tour can't open it.
 */
export function SettingsLink({ tab, onOpenTab, children }: { tab: TourTab; onOpenTab?: (tab: TourTab) => void; children?: React.ReactNode }) {
  const where = tab === "ai" ? "Settings → AI" : "Settings → Apps";
  if (!onOpenTab) return <span className="text-zinc-300">{where}</span>;
  return (
    <button type="button" onClick={() => onOpenTab(tab)} className={LINK}>
      {children ?? `Open ${where} (ends the tour)`}
    </button>
  );
}
