import { useEffect, useReducer, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { IconCheck, IconExclamationMark } from "@tabler/icons-react";
import {
  createTestState,
  testReducer,
  unresolved,
  TRANSCRIBE_TIMEOUT_DETAIL,
  type CheckId,
  type CheckState,
  type DictationReport,
  type Failure,
  type TestState,
} from "../../lib/diagnostics";
import { listWhisperModels, type WhisperModelInfo } from "../../lib/stt";
import type { AppSettings } from "../../stores/appStore";
import { AudioDeviceSelect, Select, Toggle } from "../settings/PreferencesForm";
import { HotkeyPicker, Keycaps } from "../settings/HotkeyPicker";
import { useOptionalHotkeys } from "../settings/PasteHotkeys";
import { rememberTryText } from "../../lib/tour";
import { log } from "../../lib/logger";

const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);
const PASTE_KEYS = IS_MAC ? "⌘V" : "Ctrl+V";

/** The OS pages a fix opens (each one is allowed in capabilities/default.json). */
const MIC_PRIVACY_URL = IS_MAC
  ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
  : "ms-settings:privacy-microphone";
const ACCESSIBILITY_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

/** Waiting this long with no recording-start means the hotkey never reached Voki. */
const IDLE_MS = 12_000;
/** After Voki delivers the text, the box has this long to receive it. */
const BOX_MS = 3_000;
/**
 * After the stop, speech to text has this long before the test calls it stuck.
 * The first attempt may load the model, so it gets longer.
 */
const TRANSCRIBE_FIRST_MS = 90_000;
const TRANSCRIBE_MS = 45_000;
/** Rust's watchdog ended the dictation (the overlay's report error). */
const WATCHDOG_ERROR = "Speech to text didn't finish in time";

const FOCUS_RING = "outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70";
const SOFT = `h-8 shrink-0 inline-flex items-center px-3 rounded-md text-xs font-medium text-accent-light bg-accent/[0.12] hover:bg-accent/[0.2] hover:text-white transition-colors ${FOCUS_RING}`;
const LINK = `rounded text-xs text-zinc-300 underline decoration-white/25 underline-offset-2 hover:text-white hover:decoration-white/60 transition-colors ${FOCUS_RING}`;
const GHOST = `h-10 shrink-0 px-4 rounded-lg text-sm font-medium text-zinc-300 hover:text-white hover:bg-white/[0.05] transition-colors ${FOCUS_RING}`;
const PRIMARY = `h-10 shrink-0 px-5 rounded-lg text-sm font-semibold bg-accent-light text-zinc-950 hover:bg-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-accent-light ${FOCUS_RING} focus-visible:ring-offset-2 focus-visible:ring-offset-dark-base`;

const CHECKS: { id: CheckId; name: string }[] = [
  { id: "hotkey", name: "Hotkey" },
  { id: "microphone", name: "Microphone" },
  { id: "transcription", name: "Speech to text" },
  { id: "pasting", name: "Pasting" },
];
/** The part's name as the checks show it ("Speech to text"). */
export const checkName = (id: CheckId) => CHECKS.find((c) => c.id === id)?.name ?? "A part";

const STATE_WORDS: Record<CheckState, string> = {
  pending: "not checked yet",
  running: "checking",
  ok: "works",
  failed: "didn't work",
};

interface TestDictationProps {
  settings: AppSettings;
  onUpdate: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
  /** onboarding: step 3 with Back · Skip test · Next. standalone: About → Help, with Done. */
  mode: "onboarding" | "standalone";
  /**
   * Leaving after a result: null when the test passed, else the part still failing
   * ("Finish anyway"). In onboarding, "Next: quick tour" calls onDone(null).
   */
  onDone: (failed: CheckId | null) => void;
  /** Leaving with nothing tried or nothing failed. Writes nothing. */
  onSkip: () => void;
  /** Onboarding: back to the setup step. */
  onBack?: () => void;
  /** Onboarding, after a pass: "Start using Voki" (skips the tour). Without it the link isn't shown. */
  onStartUsing?: () => void;
  /** Standalone: opens Settings → Speech for "Choose another model". Without it the model list is shown inline. */
  onOpenSpeech?: () => void;
  /** How long waiting lasts before the hotkey hint. Only the preview changes it. */
  idleMs?: number;
}

/**
 * Try it: one real dictation into a text box in this window. The box is the
 * target app, so the real hotkey, overlay, microphone, model and paste are all
 * tested; each of the four checks lights up as its part is proven, and a failure
 * names the part and offers its fix. Pasting passes only when the box itself
 * receives the text.
 */
export function TestDictation({
  settings,
  onUpdate,
  mode,
  onDone,
  onSkip,
  onBack,
  onStartUsing,
  onOpenSpeech,
  idleMs = IDLE_MS,
}: TestDictationProps) {
  const [state, dispatch] = useReducer(testReducer, { mac: IS_MAC }, createTestState);
  const [box, setBox] = useState("");
  const [attempts, setAttempts] = useState(0);
  // Bumped by Try again so the idle timer starts over
  const [round, setRound] = useState(0);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // The last part that failed in this session, until a pass. Kept across Try again,
  // so leaving never reads as all clear when it wasn't.
  const [openFailure, setOpenFailure] = useState<CheckId | null>(null);

  const local = settings.sttEngine === "local";
  const toggleMode = settings.hotkeyMode === "toggle";

  // The box is where the paste lands: it starts focused
  useEffect(() => {
    boxRef.current?.focus({ preventScroll: true });
  }, []);

  // Rust and overlay events
  useEffect(() => {
    // The overlay also reports a recorder error; the reducer already has it from recording-error
    let micErrorGen: number | null = null;
    // Dictations into another app while this is open: not part of the test
    const elsewhere = new Set<number>();
    const subs = [
      listen<{ generation: number; kind?: "dictate" | "transform" | null }>("recording-start", (e) => {
        if (e.payload?.kind === "transform") return;
        if (!document.hasFocus()) {
          elsewhere.add(e.payload.generation);
          return;
        }
        setBox("");
        setAttempts((n) => n + 1);
        dispatch({ type: "started", generation: e.payload.generation });
        // A fix button may have had focus; the paste has to land in the box
        boxRef.current?.focus({ preventScroll: true });
      }),
      listen("recording-stop", () => dispatch({ type: "stopped" })),
      listen<DictationReport>("dictation-report", (e) => {
        const r = e.payload;
        if (elsewhere.has(r.generation)) return;
        if (r.result === "error" && micErrorGen !== null && r.generation === micErrorGen) return;
        dispatch({ type: "report", report: r });
      }),
      listen<{ message: string; generation?: number; kind?: "dictate" | "transform" }>("recording-error", (e) => {
        if (e.payload.kind === "transform") return;
        if (!document.hasFocus()) {
          if (e.payload.generation != null) elsewhere.add(e.payload.generation);
          return;
        }
        micErrorGen = e.payload.generation ?? null;
        dispatch({ type: "micError", message: e.payload.message });
      }),
    ];
    return () => subs.forEach((p) => p.then((off) => off()).catch(() => {}));
  }, []);

  // Whether this window has focus: the wait below only counts while it does
  const [focused, setFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const on = () => setFocused(true);
    const off = () => setFocused(false);
    window.addEventListener("focus", on);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("focus", on);
      window.removeEventListener("blur", off);
    };
  }, []);

  // Nothing started: after a while with the window in front, suspect the hotkey
  // (time spent in another window doesn't count; coming back starts the wait over)
  useEffect(() => {
    if (state.phase !== "waiting" || state.checks.hotkey === "ok" || !focused) return;
    const t = setTimeout(() => dispatch({ type: "idleTimeout" }), idleMs);
    return () => clearTimeout(t);
  }, [state.phase, state.checks.hotkey, round, idleMs, settings.hotkey, focused]);

  // Delivered, but the box hasn't got it: give the paste a moment, then call it
  const waitingForBox = state.awaitingBox && state.checks.pasting === "running" && state.hint === null;
  useEffect(() => {
    if (!waitingForBox) return;
    const t = setTimeout(() => dispatch({ type: "boxTimeout" }), BOX_MS);
    return () => clearTimeout(t);
  }, [waitingForBox, state.generation]);

  // Stopped, and no transcript for too long: a way out instead of waiting for ever
  const stuckCandidate = state.phase === "transcribing" && state.checks.transcription === "pending";
  const attemptsRef = useRef(attempts);
  attemptsRef.current = attempts;
  useEffect(() => {
    if (!stuckCandidate) return;
    const ms = attemptsRef.current <= 1 ? TRANSCRIBE_FIRST_MS : TRANSCRIBE_MS;
    const t = setTimeout(() => dispatch({ type: "transcribeTimeout" }), ms);
    return () => clearTimeout(t);
  }, [stuckCandidate, state.generation]);

  // Record the result: a pass at once, a failure only when leaving with it.
  // The hotkey hint (nothing started yet) is a question, not a result: never recorded.
  const hotkeyHint = state.failure?.reason === "hotkeyIdle";
  const failedNow = hotkeyHint ? null : unresolved(state);
  useEffect(() => {
    if (state.phase === "passed") {
      setOpenFailure(null);
      // In memory only, for the tour's cleanup card ("Clean up my sentence")
      rememberTryText(state.text);
      onUpdate("dictationCheck", { at: Date.now(), failed: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase]);
  useEffect(() => {
    if (failedNow) setOpenFailure(failedNow);
  }, [failedNow]);
  // A part that failed earlier and has since worked (a later press proved the hotkey, say)
  const fixedNow = openFailure !== null && state.checks[openFailure] === "ok";
  useEffect(() => {
    if (fixedNow) setOpenFailure(null);
  }, [fixedNow]);

  const passed = state.phase === "passed";
  // What leaving now would record (read this, not openFailure, which lags a render)
  const pending: CheckId | null = passed ? null : (failedNow ?? (fixedNow ? null : openFailure));

  const tryAgain = () => {
    dispatch({ type: "reset" });
    setBox("");
    setRound((n) => n + 1);
    boxRef.current?.focus({ preventScroll: true });
  };

  const finishAnyway = () => {
    if (!pending) return;
    onUpdate("dictationCheck", { at: Date.now(), failed: pending });
    onDone(pending);
  };

  const leave = () => {
    if (passed) onDone(null);
    else if (pending) finishAnyway();
    else onSkip();
  };

  const open = (url: string) => openUrl(url).catch((err) => log.warn("TestDictation", "Couldn't open", url, err));

  const onBox = (value: string) => {
    setBox(value);
    dispatch({ type: "boxReceived", text: value });
  };

  const status = statusLine(state, settings);
  const summary = summaryText(state, status.text, settings);
  // Stopped, and no transcript yet
  const transcribing = state.phase === "transcribing" && state.checks.transcription === "pending";
  const firstLoad = transcribing && attempts === 1 && local;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="flex-1 overflow-y-auto">
        <section aria-labelledby="try-title" className="w-full max-w-[460px] mx-auto px-6 pt-4 pb-10">
          <h2 id="try-title" className="flex items-center gap-2.5 text-[15px] font-semibold text-white mb-5">
            {mode === "onboarding" && (
              <span className="w-6 h-6 rounded-full bg-accent/[0.16] text-accent-light text-xs font-semibold flex items-center justify-center tabular-nums">
                3
              </span>
            )}
            {mode === "onboarding" ? "Try it" : "Test dictation"}
          </h2>

          <div className="space-y-4">
            {/* What to do now, or what's happening */}
            <div
              key={status.key}
              className={`try-settle min-h-7 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] ${
                status.tone === "ok" ? "text-emerald-300" : "text-zinc-200"
              }`}
            >
              {status.bars && (
                <span className="try-level flex items-end gap-[3px] h-4 mr-1" aria-hidden>
                  {Array.from({ length: 7 }, (_, i) => (
                    <i key={i} />
                  ))}
                </span>
              )}
              {status.tone === "ok" && <IconCheck size={15} stroke={2.5} aria-hidden className="shrink-0" />}
              {status.node}
            </div>

            <div>
              <label htmlFor="try-box" className="sr-only">
                Test box. Dictate here; your words appear in it.
              </label>
              <textarea
                id="try-box"
                ref={boxRef}
                value={box}
                onChange={(e) => onBox(e.target.value)}
                onPaste={(e) => {
                  // The input event that follows also sends the value; this one is early for a slow render
                  const pasted = e.clipboardData.getData("text");
                  const el = e.currentTarget;
                  const next = el.value.slice(0, el.selectionStart) + pasted + el.value.slice(el.selectionEnd);
                  dispatch({ type: "boxReceived", text: next });
                }}
                placeholder="Your words appear here"
                rows={3}
                spellCheck={false}
                dir="auto"
                className="w-full min-h-[92px] resize-none px-3.5 py-3 rounded-[10px] border border-white/[0.08] bg-dark-surface text-sm leading-relaxed text-white placeholder:text-zinc-400 [unicode-bidi:plaintext] text-start outline-none transition-[border-color,box-shadow] duration-150 hover:border-white/[0.16] focus:border-accent/60 focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-accent)_14%,transparent)]"
              />
            </div>

            <ul aria-label="Checks" className="flex flex-wrap gap-1.5">
              {CHECKS.map((c) => (
                <CheckChip
                  key={c.id}
                  name={c.name}
                  // Speech to text is what's being worked on while transcribing
                  state={transcribing && c.id === "transcription" ? "running" : state.checks[c.id]}
                />
              ))}
            </ul>
            <p role="status" aria-live="polite" className="sr-only">
              {summary}
            </p>

            {firstLoad && (
              <p className="try-settle text-xs leading-relaxed text-zinc-400">
                Loading the model for the first time. This takes a few seconds once.
              </p>
            )}

            {state.failure && (
              <FixPanel
                key={`${state.failure.check}-${state.failure.reason}`}
                failure={state.failure}
                settings={settings}
                onUpdate={onUpdate}
                local={local}
                toggleMode={toggleMode}
                onTryAgain={tryAgain}
                onOpen={open}
                onOpenSpeech={onOpenSpeech}
                onboarding={mode === "onboarding"}
              />
            )}

            {!passed && state.phase !== "failed" && state.hint === "copiedOnly" && (
              <div className="try-settle pt-1">
                <Toggle
                  checked={settings.autoPaste}
                  onChange={(v) => {
                    onUpdate("autoPaste", v);
                    // Turned on: try again, so the next dictation shows the paste
                    if (v) tryAgain();
                  }}
                  label="Paste automatically"
                  description="Voki puts the text where your cursor is. Turn it on and dictate again."
                />
              </div>
            )}

            {passed && (
              <div className="try-settle pt-1 space-y-5">
                <Toggle
                  checked={settings.autoPaste}
                  onChange={(v) => onUpdate("autoPaste", v)}
                  label="Paste automatically"
                  description={`Optional. Off: Voki copies the text and you press ${PASTE_KEYS}.`}
                />
                <AfterPass settings={settings} onUpdate={onUpdate} />
              </div>
            )}
          </div>
        </section>
      </div>

      <footer className="shrink-0 border-t border-white/[0.06] bg-dark-base">
        <div className="w-full max-w-[460px] mx-auto px-6 py-4 flex items-center justify-between gap-3">
          {mode === "onboarding" && onBack ? (
            <button type="button" onClick={onBack} className={`${GHOST} -ml-4`}>
              Back
            </button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-4 min-w-0">
            {/* The fix panel already says it; after Try again it's gone, so say it here */}
            {pending && !state.failure && (
              <p className="text-xs text-amber-300 text-end">{checkName(pending)} isn't working yet.</p>
            )}
            {mode === "standalone" ? (
              <button type="button" onClick={leave} className={pending ? `${GHOST} border border-white/[0.08]` : PRIMARY}>
                {pending ? "Finish anyway" : "Done"}
              </button>
            ) : passed ? (
              <>
                {onStartUsing && (
                  <button type="button" onClick={onStartUsing} className={LINK}>
                    Start using Voki
                  </button>
                )}
                <button type="button" onClick={() => onDone(null)} className={PRIMARY}>
                  Next: quick tour
                </button>
              </>
            ) : pending ? (
              <button type="button" onClick={finishAnyway} className={`${GHOST} border border-white/[0.08]`}>
                Finish anyway
              </button>
            ) : (
              // Next appears once the test passes
              <button type="button" onClick={onSkip} className={LINK}>
                Skip test
              </button>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}

/**
 * After a pass: Esc (the way out of a dictation) and the optional keys that
 * paste the last dictation again, with the same conflict rules as Settings.
 */
function AfterPass({ settings, onUpdate }: { settings: AppSettings; onUpdate: TestDictationProps["onUpdate"] }) {
  const { errors, set } = useOptionalHotkeys({ settings, onUpdate });
  const value = settings.pasteLastHotkey ?? "";
  const error = errors.pasteLastHotkey;
  return (
    <>
      <p className="text-[13px] leading-relaxed text-zinc-300">
        Didn't mean it? Press{" "}
        {/* A keycap at text height, so the lines stay evenly spaced */}
        <kbd className="inline-block px-1.5 rounded bg-white/[0.07] border border-white/[0.1] border-b-white/[0.04] font-sans text-xs font-medium leading-[18px] text-zinc-100">
          Esc
        </kbd>{" "}
        while dictating, even during transcription, and nothing is pasted.
      </p>
      <div>
        <div className="flex items-center justify-between gap-6">
          <div className="min-w-0">
            <p id="paste-again-label" className="text-sm font-medium text-zinc-100">
              Paste it again
            </p>
            <p className="text-xs leading-relaxed text-zinc-400 mt-1">Optional keys for when a dictation lands in the wrong window.</p>
          </div>
          <div className="w-[200px] shrink-0">
            <HotkeyPicker
              compact
              hideLabel
              label="Paste it again"
              mac={IS_MAC}
              emptyLabel="No keys"
              value={value}
              onChange={(v) => void set("pasteLastHotkey", v)}
            />
          </div>
        </div>
        {(error || value) && (
          <div className="flex items-start justify-between gap-4 mt-2">
            <p className={`text-xs leading-relaxed ${error ? "text-red-300" : "text-zinc-400"}`} role={error ? "alert" : undefined}>
              {error ?? "Works in any app, any time after a dictation."}
            </p>
            {value && (
              <button type="button" onClick={() => void set("pasteLastHotkey", "")} className={`text-xs text-zinc-400 hover:text-zinc-100 shrink-0 rounded ${FOCUS_RING}`}>
                Remove hotkey
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function CheckChip({ name, state }: { name: string; state: CheckState }) {
  const tone =
    state === "ok"
      ? "border-white/[0.08] text-zinc-200"
      : state === "running"
        ? "border-accent/40 text-accent-light"
        : state === "failed"
          ? "border-amber-400/25 bg-amber-400/[0.07] text-amber-300"
          : "border-white/[0.08] text-zinc-400";
  return (
    <li className={`flex-auto flex items-center gap-[5px] h-8 px-[7px] rounded-lg border text-xs whitespace-nowrap transition-colors duration-200 ${tone}`}>
      <span
        aria-hidden
        className={`w-3.5 h-3.5 shrink-0 rounded-full grid place-items-center ${
          state === "ok"
            ? "bg-emerald-400/[0.18] text-emerald-300"
            : state === "failed"
              ? "bg-amber-400/[0.18] text-amber-300"
              : state === "running"
                ? "border-[1.5px] border-accent-light border-t-transparent motion-safe:animate-spin"
                : "border-[1.5px] border-zinc-600"
        }`}
      >
        {state === "ok" && <IconCheck size={10} stroke={3.5} />}
        {state === "failed" && <IconExclamationMark size={10} stroke={3.5} />}
      </span>
      <span>{name}</span>
      <span className="sr-only">: {STATE_WORDS[state]}</span>
    </li>
  );
}

interface Status {
  /** Changes when the line's meaning changes (it settles in again). */
  key: string;
  node: React.ReactNode;
  /** The same, as plain words for the live region. */
  text: string;
  tone?: "ok";
  bars?: boolean;
}

function statusLine(state: TestState, settings: AppSettings): Status {
  const toggle = settings.hotkeyMode === "toggle";
  if (state.phase === "listening") {
    const text = toggle ? "Listening. Press the keys again when you're done." : "Listening. Let go of the keys when you're done.";
    return { key: "listening", bars: true, node: text, text };
  }
  if (state.phase === "passed") {
    const text = settings.autoPaste
      ? "It works. Voki will paste the same way into any app."
      : `It works. In any app, press ${PASTE_KEYS} when Voki says Copied.`;
    return { key: `passed-${settings.autoPaste}`, tone: "ok", node: text, text };
  }
  if (state.phase !== "failed" && state.hint === "copiedOnly") {
    const text = `Copied. Press ${PASTE_KEYS} to paste it here.`;
    return { key: "copied", node: text, text };
  }
  if (state.phase !== "failed" && state.awaitingBox) return { key: "pasting", node: "Pasting…", text: "Pasting." };
  if (state.phase === "transcribing") {
    return { key: "transcribing", node: "Turning your words into text…", text: "Turning your words into text." };
  }
  // Waiting, or failed (the fix panel says what went wrong; this is how to try again)
  const verb = toggle ? "Press" : "Hold";
  const tail = toggle ? "say a sentence, then press it again." : "say a sentence, then let go.";
  return {
    key: "waiting",
    node: (
      <>
        {verb}
        <span className="inline-flex items-center">
          <Keycaps hotkey={settings.hotkey} />,
        </span>
        <span>{tail}</span>
      </>
    ),
    text: `${verb} ${settings.hotkey}, ${tail}`,
  };
}

/** One line for screen readers: what's happening, or what failed. */
function summaryText(state: TestState, status: string, settings: AppSettings): string {
  if (!state.failure) return status;
  const local = settings.sttEngine === "local";
  return `${checkName(state.failure.check)} didn't work. ${failureCopy(state.failure, settings, local).title}.`;
}

/** Title and explanation for each failure reason. */
function failureCopy(f: Failure, settings: AppSettings, local: boolean): { title: string; body: string } {
  const mic = settings.microphone.label;
  switch (f.reason) {
    case "silent":
      return {
        title: mic ? `Voki didn't hear anything from ${mic}` : "Voki didn't hear anything",
        body: "It may be muted, or a different microphone is the one you use. Pick it and try again.",
      };
    case "micMissing":
      return {
        title: "Voki couldn't find a microphone",
        body: "Plug one in or pick another, then try again.",
      };
    case "micBusy":
      if (f.detail && /didn't respond/i.test(f.detail)) {
        return {
          title: "The microphone didn't respond",
          body: "Another app may be holding it, or it went to sleep. Pick another or try again.",
        };
      }
      return {
        title: "Another app is holding the microphone",
        body: "Close the app that's using it, or pick another microphone, then try again.",
      };
    case "micUnusable":
      return {
        title: "Voki can't use this microphone",
        body: "Pick another microphone, then try again.",
      };
    case "micBlocked":
      return IS_MAC
        ? {
            title: "macOS is blocking Voki from the microphone",
            body: "Turn on Voki under Privacy & Security → Microphone, then try again.",
          }
        : {
            title: "Windows is blocking microphone access for desktop apps",
            body: "Turn on \"Let desktop apps access your microphone\", then try again.",
          };
    case "hotkeyIdle": {
      return {
        title: settings.hotkeyMode === "toggle" ? "Pressing the keys didn't start a dictation?" : "Holding the keys didn't start a dictation?",
        body: `Another app may already use ${settings.hotkey}. Choose different keys.`,
      };
    }
    case "transcribeError":
      if (f.detail === "Heard sound but no words") {
        return {
          title: "Voki heard sound but no words",
          body: local
            ? "Speak a little closer to the microphone and try again. If it keeps happening, try another model."
            : "Speak a little closer to the microphone and try again.",
        };
      }
      if (f.detail === TRANSCRIBE_TIMEOUT_DETAIL || f.detail === WATCHDOG_ERROR) {
        return {
          title: "Speech to text is taking too long",
          body: local
            ? "Restart Voki (Quit from its tray icon, then open it again), or choose another model, then try again."
            : "Check your internet connection, or restart Voki (Quit from its tray icon, then open it again), then try again.",
        };
      }
      return {
        title: "Speech to text didn't work",
        body: f.detail || "The speech couldn't be turned into text.",
      };
    case "pasteNotSeen":
      return {
        title: "The text didn't arrive in the box",
        body: "Another window may have been in front when Voki pasted.",
      };
    case "pasteUnavailable":
      return {
        title: "Voki couldn't paste",
        body:
          f.detail && /^Couldn't/.test(f.detail)
            ? f.detail
            : "Keys were still held down when Voki tried, so the text was copied instead. Let go of every key after you speak, then try again.",
      };
    case "accessibility":
      return {
        title: "Voki needs Accessibility permission to paste",
        body: "Without it, dictations are copied and you paste them yourself.",
      };
  }
}

function FixPanel({
  failure,
  settings,
  onUpdate,
  local,
  toggleMode,
  onTryAgain,
  onOpen,
  onOpenSpeech,
  onboarding,
}: {
  failure: Failure;
  settings: AppSettings;
  onUpdate: TestDictationProps["onUpdate"];
  local: boolean;
  toggleMode: boolean;
  onTryAgain: () => void;
  onOpen: (url: string) => void;
  onOpenSpeech?: () => void;
  onboarding: boolean;
}) {
  const { title, body } = failureCopy(failure, settings, local);
  const tryAgain = (
    <button type="button" onClick={onTryAgain} className={SOFT}>
      Try again
    </button>
  );
  const tryAgainLink = (
    <button type="button" onClick={onTryAgain} className={LINK}>
      Try again
    </button>
  );

  let actions: React.ReactNode;
  switch (failure.reason) {
    case "silent":
    case "micMissing":
    case "micBusy":
    case "micUnusable":
      actions = (
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            <AudioDeviceSelect compact value={settings.microphone} onChange={(v) => onUpdate("microphone", v)} />
          </div>
          <button type="button" onClick={onTryAgain} className={`${SOFT} h-9`}>
            Try again
          </button>
        </div>
      );
      break;
    case "micBlocked":
      actions = (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => onOpen(MIC_PRIVACY_URL)} className={SOFT}>
            Open microphone settings
          </button>
          {tryAgainLink}
        </div>
      );
      break;
    case "hotkeyIdle":
      actions = (
        <div className="space-y-2">
          <HotkeyPicker
            value={settings.hotkey}
            label="Dictation hotkey"
            onChange={(hotkey) => {
              onUpdate("hotkey", hotkey);
              onTryAgain();
            }}
          />
          <p className="text-xs leading-relaxed text-zinc-400">
            Or {toggleMode ? "press" : "hold"} the keys again: the test is still listening for them.
          </p>
        </div>
      );
      break;
    case "transcribeError":
      actions = (
        <div className="flex items-start gap-2">
          {local && !onOpenSpeech && <ModelSelect settings={settings} onUpdate={onUpdate} onboarding={onboarding} />}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={onTryAgain} className={`${SOFT} h-9`}>
              Try again
            </button>
            {local && onOpenSpeech && (
              <button type="button" onClick={onOpenSpeech} className={LINK}>
                Choose another model
              </button>
            )}
          </div>
        </div>
      );
      break;
    case "pasteNotSeen":
      actions = (
        <button type="button" onClick={onTryAgain} className={SOFT}>
          Click in the box and try again
        </button>
      );
      break;
    case "accessibility":
      actions = (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => onOpen(ACCESSIBILITY_URL)} className={SOFT}>
            Open Accessibility settings
          </button>
          {tryAgainLink}
        </div>
      );
      break;
    default:
      actions = tryAgain;
  }

  return (
    <div className="try-settle rounded-[10px] border border-amber-400/25 bg-amber-400/[0.07] px-3.5 py-3 space-y-2.5">
      <div>
        <p className="text-[13px] font-medium text-amber-100 [overflow-wrap:anywhere]">{title}</p>
        <p className="text-xs leading-relaxed text-zinc-300 mt-1 [overflow-wrap:anywhere]">{body}</p>
      </div>
      {actions}
    </div>
  );
}

/** The downloaded models, to switch to another one when this one fails. */
function ModelSelect({
  settings,
  onUpdate,
  onboarding,
}: {
  settings: AppSettings;
  onUpdate: TestDictationProps["onUpdate"];
  onboarding: boolean;
}) {
  const [models, setModels] = useState<WhisperModelInfo[] | null>(null);
  useEffect(() => {
    listWhisperModels()
      .then((all) => setModels(all.filter((m) => m.downloaded)))
      .catch(() => setModels([]));
  }, []);
  if (!models) return null;
  if (models.length < 2) {
    return <p className="flex-1 text-xs leading-relaxed text-zinc-300 self-center">Choose a different model in Settings → Speech{onboarding ? " after setup" : ""}.</p>;
  }
  return (
    <div className="flex-1 min-w-0">
      <Select
        compact
        label="Model"
        description="Another model may work better."
        value={settings.whisperModel}
        onChange={(id) => onUpdate("whisperModel", id)}
        options={models.map((m) => ({ value: m.id, label: `${m.name} (${m.size_label})` }))}
      />
    </div>
  );
}
