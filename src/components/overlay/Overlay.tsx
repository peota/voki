import { useEffect, useRef, useState } from "react";
import { listen, emit } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { WaveIndicator } from "./WaveIndicator";
import { CheckmarkIndicator } from "./CheckmarkIndicator";
import { useSpeechToText, type SttResult } from "../../hooks/useSpeechToText";
import { useAppStore, defaultSettings, type OverlayTheme } from "../../stores/appStore";
import { useSettings, loadSettingsFromDisk, loadOverlayPosition, saveOverlayPosition, toggleAutoPaste, rememberApp } from "../../hooks/useSettings";
import { deepgramConnection } from "../../lib/deepgramConnection";
import { pcmCapture } from "../../lib/pcmCapture";
import { audioLevelMonitor } from "../../lib/audioLevelMonitor";
import { OVERLAY_EFFECTS } from "../../lib/special";
import { paletteFor } from "../../lib/colors";
import { SpecialIndicator } from "./SpecialIndicator";
import { postProcess } from "../../lib/pipeline";
import { enhanceOptions, providerProblem, transformErrorReason, transformText } from "../../lib/enhance";
import { appIsTerminal, appName, developerOn, settingsForApp, type ForegroundApp } from "../../lib/profiles";
import { liveTranscript } from "../../lib/deepgramConnection";
import { deepgramKeyterms } from "../../lib/vocabulary";
import { deepgramPlan, languageNoticeMessage, type StartLanguage } from "../../lib/languages";
import type { HistoryEntry } from "../../lib/history";
import { log } from "../../lib/logger";
import { micFallbackMessage, type MicFallback } from "../../lib/mic";
import { createSessionGuard } from "../../lib/dictationSession";
import type { DictationReport, InsertOutcome } from "../../lib/diagnostics";
import { IconAlertCircle, IconClipboardText, IconCode, IconLoader2 } from "@tabler/icons-react";

const IS_MAC = navigator.userAgent.includes("Mac");

function friendlyError(err: any): string {
  const msg = err?.message || String(err);
  const name = err?.name || "";

  if (msg.includes("API key")) return "No API key configured";
  if (name === "NotAllowedError") return "Microphone permission denied";
  if (name === "NotFoundError") return "No microphone found";
  if (name === "NotReadableError") return "Microphone is busy or unavailable";
  if (name === "OverconstrainedError") return "Selected microphone not found";
  // From the local recorder (Rust)
  if (msg.startsWith("Microphone is busy")) return "Microphone is busy or unavailable";
  if (msg.startsWith("No microphone")) return "No microphone found";
  if (msg.includes("Whisper model not downloaded")) return "Whisper model not downloaded — download it in Settings";
  if (msg.includes("WebSocket")) return "Connection failed — check network";
  if (msg.includes("network") || msg.includes("fetch")) return "Network error";

  // Fallback: truncate raw message
  return msg.length > 40 ? msg.slice(0, 37) + "..." : msg;
}

/**
 * One message under the pill. A prompt (what to do now) reads neutral; a
 * warning (something fell back or didn't work) reads amber. On a glass chip
 * like the pill, so it stays legible over light apps, and above theme canvases.
 */
type Notice = { text: string; tone: "prompt" | "warn"; priority: number };
/** Lower wins when several want the one line: a prompt, then delivery/AI, microphone, language. */
const NOTICE = { prompt: 0, delivery: 1, mic: 2, language: 3 } as const;

// 17px tall: inside the 18px above and below the 44px pill in the 80px window
const CHIP = "glass max-w-full rounded-md px-2 py-[2px] text-[10.5px] leading-[11px]";

function OverlayNotice({ notice }: { notice: Notice }) {
  return (
    <div className="absolute inset-x-0 bottom-0 flex justify-center px-2">
      <span
        role={notice.tone === "warn" ? "alert" : "status"}
        dir="auto"
        className={`${CHIP} inline-block truncate [unicode-bidi:plaintext] ${notice.tone === "warn" ? "text-amber-200" : "text-white/90"}`}
      >
        {notice.text}
      </span>
    </div>
  );
}

const RTL_START = /^[^\p{L}]*[\u0590-\u08FF]/u;

/**
 * The end of what's been said so far, on one line along the top. The line is
 * pinned to its end, so new words always appear in the same place, and the
 * start fades out instead of being cut mid-word. `quiet`: the heard instruction
 * while the text is being changed.
 */
function LiveLine({ text, badge, quiet = false }: { text: string; badge?: string | null; quiet?: boolean }) {
  const words = text.trim();
  const rtl = RTL_START.test(words);
  return (
    <div className="absolute inset-x-0 top-0 flex justify-center px-2">
      <div aria-live="off" className={`${CHIP} inline-flex items-center gap-1.5 overflow-hidden`}>
        {badge && (
          <span aria-label={`Language ${badge}`} className="shrink-0 px-1 rounded bg-white/[0.12] text-[9.5px] font-semibold tracking-wide text-white/80">
            {badge}
          </span>
        )}
        <span
          dir={rtl ? "rtl" : "ltr"}
          className={`min-w-0 flex justify-end overflow-hidden ${
            rtl ? "[mask-image:linear-gradient(to_left,transparent,black_18px)]" : "[mask-image:linear-gradient(to_right,transparent,black_18px)]"
          }`}
        >
          <span className={`shrink-0 whitespace-nowrap [unicode-bidi:plaintext] ${quiet ? "text-zinc-300 italic" : "text-white/90"}`}>
            {quiet ? `“${words}”` : words}
          </span>
        </span>
      </div>
    </div>
  );
}

function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

interface OverlayProps {
  devMode?: boolean;
  devShowCopied?: boolean;
  devErrorMsg?: string | null;
  devOverlayTheme?: OverlayTheme;
  devShowTimer?: boolean;
  /** Dev preview: a notice, the live words, the language badge. */
  devNotice?: string | null;
  devLiveText?: string;
  devLangBadge?: string | null;
  devNoticeTone?: "prompt" | "warn";
  devHeard?: string;
  devDeveloper?: boolean;
  devPasted?: boolean;
}

export function Overlay({ devMode = false, devShowCopied, devErrorMsg, devOverlayTheme, devShowTimer, devNotice, devLiveText, devLangBadge, devNoticeTone, devHeard, devDeveloper, devPasted }: OverlayProps) {
  const {
    isRecording,
    isSpeaking,
    aiTask,
    recordingDuration,
    setRecording,
    setIsSpeaking,
    setRecordingDuration,
    setFinalTranscript,
    setAiTask,
    resetRecording,
  } = useAppStore();

  useSettings();
  const stt = useSpeechToText();
  const aiWordRef = useRef("Translating");
  // The words so far, while recording (live preview)
  const [liveTextState, setLiveText] = useState("");
  const [visible, setVisible] = useState(false);
  const [showCopied, setShowCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeState, setNotice] = useState<Notice | null>(null);
  // "Pasted" or "Copied" after delivery
  const [deliveredWord, setDeliveredWord] = useState<"Copied" | "Pasted">("Copied");
  // The instruction as heard, shown while the selected text is being changed
  const [heard, setHeard] = useState("");
  // Developer mode is on for this dictation (an app rule or the setting)
  const [devOn, setDevOn] = useState(false);
  // Detect / keyboard modes: the language a dictation was in, shown with Copied
  const [langBadgeState, setLangBadge] = useState<string | null>(null);
  const [fading, setFading] = useState(false);
  // Color (data-theme) and what the pill shows; both synced from disk when recording starts
  const [color, setColor] = useState(() => document.documentElement.getAttribute("data-theme") || "");
  const [overlayTheme, setOverlayTheme] = useState<OverlayTheme>("equalizer");
  const [timerSetting, setTimerSetting] = useState(false);
  const [autoPasteFlash, setAutoPasteFlash] = useState<boolean | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoPasteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startTimeRef = useRef<number>(0);
  // Ref to avoid stale closure in the event listeners
  const sttRef = useRef(stt);
  sttRef.current = stt;

  // Restore overlay position on mount + persist on every move (debounced)
  useEffect(() => {
    if (devMode) return;
    const win = getCurrentWebviewWindow();

    // Restore saved position, or center on screen for fresh installs
    loadOverlayPosition().then((pos) => {
      if (pos) {
        win.setPosition(new PhysicalPosition(pos.x, pos.y)).catch(() => {});
      } else {
        win.center().catch(() => {});
      }
    });

    // Save position whenever the window moves (debounced)
    let saveTimeout: ReturnType<typeof setTimeout> | null = null;
    const unlisten = win.onMoved(({ payload }) => {
      if (saveTimeout) clearTimeout(saveTimeout);
      saveTimeout = setTimeout(() => {
        saveOverlayPosition(payload.x, payload.y);
      }, 300);
    });

    return () => {
      unlisten.then((fn) => fn());
      if (saveTimeout) clearTimeout(saveTimeout);
    };
  }, [devMode]);

  const handleDragStart = async (e: React.MouseEvent) => {
    e.preventDefault();
    try {
      await getCurrentWebviewWindow().startDragging();
    } catch { /* ignore */ }
  };

  // Pre-warm the Deepgram connection on mount, and the mics only when the user
  // chose pre-capture: otherwise no microphone stays open between dictations
  useEffect(() => {
    if (devMode) return;
    loadSettingsFromDisk().then((disk) => {
      if (disk?.enablePreBuffer) {
        audioLevelMonitor
          .init(disk.microphone)
          .catch((err) => log.warn("Overlay", "Audio level monitor pre-warm failed:", err));
      }

      if (disk?.sttEngine === "cloud" && disk.deepgramApiKey) {
        const encoding = disk.enablePreBuffer ? "linear16" as const : "webm-opus" as const;
        log.debug("Overlay", `Pre-warming Deepgram connection (encoding=${encoding})`);
        deepgramConnection
          .ensureConnected(disk.deepgramApiKey, deepgramPlan(disk.languages, disk.languageMode), encoding, deepgramKeyterms(disk.vocabulary ?? []))
          .catch((err) =>
            log.warn("Overlay", "Pre-warm failed (will retry on hotkey):", err)
          );

        // Pre-capture: open the mic now so the ring buffer is filling
        if (disk.enablePreBuffer) {
          log.debug("Overlay", "Pre-warming mic for pre-buffer");
          pcmCapture
            .init(disk.microphone)
            .catch((err) =>
              log.warn("Overlay", "Mic pre-warm failed:", err)
            );
        }
      }
    });
  }, [devMode]);

  const hideOverlay = async (delay = 0) => {
    if (delay > 0) {
      await new Promise((r) => setTimeout(r, delay));
    }
    setFading(true);
    await new Promise((r) => setTimeout(r, 400));
    setVisible(false);
    setFading(false);
    setShowCopied(false);
    setErrorMsg(null);
    setNotice(null);
    setLangBadge(null);
    try {
      const win = getCurrentWebviewWindow();
      await win.hide();
    } catch { /* ignore */ }
    resetRecording();
  };

  useEffect(() => {
    if (devMode) return;
    // Each dictation gets an id; anything that finishes after a cancel is dropped
    const session = createSessionGuard();
    // The STT start of the running dictation, so a quick stop waits for it
    let startPromise: Promise<unknown> = Promise.resolve();

    const stopTimer = () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };

    /** Close the mics unless pre-capture keeps them open. */
    const releaseMics = async () => {
      const disk = await loadSettingsFromDisk();
      if (!disk?.enablePreBuffer) {
        audioLevelMonitor.dispose();
        pcmCapture.dispose();
      }
    };

    /** Tell Rust dictation `generation` is over (releases Escape), and release the mics. */
    const finishDictation = async (generation: number | null) => {
      invoke("dictation_finished", { generation }).catch((err: any) =>
        log.warn("Overlay", "dictation_finished failed:", err)
      );
      await releaseMics();
    };

    /** Show a notice unless a more important one is already showing. */
    const offerNotice = (n: Notice) => setNotice((prev) => (!prev || n.priority <= prev.priority ? n : prev));

    /** Show the overlay's final state (it may have been hidden for the paste), then fade out. */
    const showBriefly = async (ms: number) => {
      setVisible(true);
      setFading(false);
      try {
        const win = getCurrentWebviewWindow();
        if (!(await win.isVisible())) await win.show();
      } catch { /* ignore */ }
      await hideOverlay(ms);
    };

    /**
     * Tell the other windows how a dictation ended (Settings' Test dictation
     * listens). Called exactly once per dictation, on whichever path ends it.
     */
    const report = (generation: number | null, r: Omit<DictationReport, "generation">) => {
      if (generation === null) return;
      emit("dictation-report", { generation, ...r } satisfies DictationReport).catch((err) =>
        log.warn("Overlay", "dictation-report failed:", err)
      );
    };
    /** The report's kind for this dictation. */
    const reportKind = (kind: "dictate" | "transform"): DictationReport["kind"] => (kind === "transform" ? "transform" : "dictation");

    // The dictation whose recording UI is live (timer, level meter, ducked volume)
    let recordingId: number | null = null;
    // Rust's number for the current dictation
    let currentGeneration: number | null = null;
    // Whether this dictation shows its language (detect / keyboard modes)
    let showLanguage = false;
    // When the current dictation started, for its history entry
    let startedAt = 0;
    // A dictation, or an instruction for the selected text (transform hotkey)
    let currentKind: "dictate" | "transform" = "dictate";
    // The app being typed into, from Rust at hotkey press
    let currentApp: ForegroundApp | null = null;

    /** End the recording UI: timer, level meter, focus-mode volume. */
    const endRecordingUi = () => {
      recordingId = null;
      liveTranscript.listener = null;
      setLiveText("");
      // A prompt ("say how to change…") is over once the recording is
      setNotice((prev) => (prev?.tone === "prompt" ? null : prev));
      setRecording(false);
      audioLevelMonitor.stop();
      stopTimer();
      // Focus mode: always restore volume (safe no-op if not ducked)
      invoke("focus_restore_volume").catch((err: any) =>
        log.warn("Overlay", "Focus restore failed:", err)
      );
    };

    const unlistenStart = listen<{
      generation: number;
      micFallback?: MicFallback | null;
      language?: StartLanguage | null;
      kind?: "dictate" | "transform" | null;
      app?: ForegroundApp | null;
    }>("recording-start", async (event) => {
      log.debug("Overlay", "recording-start event received");
      // A dictation still running here is over: its own flow drops out at the session checks
      if (session.current() !== null) {
        report(currentGeneration, { result: "cancelled", kind: reportKind(currentKind), peak: audioLevelMonitor.peak });
      }
      audioLevelMonitor.resetPeak();
      const id = session.begin();
      const generation = event.payload?.generation ?? null;
      currentGeneration = generation;
      startedAt = Date.now();
      recordingId = id;
      showLanguage = false;
      currentKind = event.payload?.kind ?? "dictate";
      currentApp = event.payload?.app ?? null;
      if (currentApp) rememberApp({ id: currentApp.id, name: appName(currentApp) });
      setLiveText("");
      setHeard("");
      setDevOn(false);
      setDeliveredWord("Copied");
      const stillRecording = () => recordingId === id;
      // Several things can fall back at once (microphone, keyboard layout): the most important one shows
      const addNotice = (text: string, priority: number, tone: Notice["tone"] = "warn") => {
        if (session.isCurrent(id)) offerNotice({ text, tone, priority });
      };

      // Start the engine first, so a quick stop (or Escape) waits for exactly this start
      const starting = (async () => {
        log.debug("Overlay", "Starting STT...");
        const { micFallback, languageNote } = await sttRef.current.start(event.payload?.language ?? null);
        log.debug("Overlay", "STT started OK");
        if (!session.isCurrent(id)) {
          // Cancelled while the engine was starting
          sttRef.current.cancel();
          return;
        }
        if (micFallback) {
          const disk = await loadSettingsFromDisk();
          addNotice(micFallbackMessage(disk?.microphone.label ?? "", micFallback), NOTICE.mic);
        }
        // The cloud engine couldn't use the chosen language
        if (languageNote) addNotice(languageNote, NOTICE.language);

        // Voice activity detection (the level meter), init lazily if not pre-warmed.
        // Not awaited: the stop waits for `starting`, and a microphone that never
        // answers (a WebView permission prompt) must not hold up the dictation.
        void (async () => {
          try {
            if (!audioLevelMonitor.isInitialized) {
              const disk = await loadSettingsFromDisk();
              if (!stillRecording()) return;
              await audioLevelMonitor.init(disk?.microphone);
            }
            if (stillRecording()) audioLevelMonitor.start(setIsSpeaking);
          } catch (vadErr) {
            log.warn("Overlay", "VAD start failed (animation will stay active):", vadErr);
            setIsSpeaking(true); // Fallback: keep animation playing
          }
        })();
      })();
      startPromise = starting.catch(() => {});

      resetRecording();
      setShowCopied(false);
      setErrorMsg(null);
      setNotice(null);
      setLangBadge(null);
      setVisible(true);
      setFading(false);
      setRecording(true);

      // Meanwhile: theme, focus mode, window position, timer
      (async () => {
        try {
          // Sync theme + overlay style from disk (settings window may have changed them)
          const disk = await loadSettingsFromDisk();
          if (disk?.theme) {
            document.documentElement.setAttribute("data-theme", disk.theme);
            setColor(disk.theme);
          }
          setOverlayTheme(disk?.overlayTheme || "equalizer");
          setTimerSetting(disk?.showRecordingTime ?? false);
          // Live preview: the cloud engine's words as they come (local: the live-transcript event)
          if (disk?.livePreview && stillRecording()) {
            liveTranscript.listener = (t) => {
              if (stillRecording()) setLiveText(t);
            };
          }
          const forApp = disk ? settingsForApp(disk, currentApp) : null;
          if (forApp && developerOn(forApp) && stillRecording()) setDevOn(true);
          if (currentKind === "transform" && stillRecording()) {
            // Changing text needs AI: say so now, not after the user has spoken
            if (forApp && providerProblem(forApp.aiProvider)) {
              session.cancel();
              endRecordingUi();
              sttRef.current.cancel();
              await finishDictation(generation);
              report(generation, { result: "error", kind: "transform", error: "Changing text needs AI. Set it up in Settings → AI" });
              setErrorMsg("Changing text needs AI. Set it up in Settings → AI");
              await showBriefly(3000);
              return;
            }
            addNotice("Say how to change the selected text", NOTICE.prompt, "prompt");
          }
          // The local engine reports a microphone fallback with the event itself
          if (event.payload?.micFallback) {
            addNotice(micFallbackMessage(disk?.microphone.label ?? "", event.payload.micFallback), NOTICE.mic);
          }
          // Keyboard mode fell back to the main language: say so
          const lang = event.payload?.language;
          const message = lang ? languageNoticeMessage(lang.notice, lang.language ?? lang.hint) : null;
          if (message && stillRecording()) addNotice(message, NOTICE.language);
          // Detect / keyboard modes show the language used; keyboard knows it already
          showLanguage = !!disk && disk.languageMode !== "fixed" && (disk.languages?.length ?? 0) > 1;
          if (showLanguage && lang?.language && session.isCurrent(id)) setLangBadge(lang.language.toUpperCase());
          // Focus mode: duck system volume while recording
          if (disk?.focusMode && stillRecording()) {
            invoke("focus_duck_volume").catch((err: any) =>
              log.warn("Overlay", "Focus duck failed:", err)
            );
          }
        } catch { /* ignore */ }

        try {
          const win = getCurrentWebviewWindow();
          // Restore saved position before showing, or center for fresh installs
          try {
            const pos = await loadOverlayPosition();
            if (pos) {
              await win.setPosition(new PhysicalPosition(pos.x, pos.y));
            } else {
              await win.center();
            }
          } catch { /* position restore failed — use default */ }
          // Never focused (focusable: false): the app being dictated into keeps the keyboard
          if (session.isCurrent(id)) await win.show();
        } catch { /* ignore */ }

        if (stillRecording()) {
          stopTimer();
          startTimeRef.current = Date.now();
          timerRef.current = setInterval(() => {
            setRecordingDuration(Date.now() - startTimeRef.current);
          }, 100);
        }
      })();

      try {
        await starting;
      } catch (err: any) {
        log.error("Overlay", "STT start failed:", err?.message || String(err));
        if (!session.isCurrent(id)) return;
        session.cancel();
        report(generation, { result: "error", kind: reportKind(currentKind), error: friendlyError(err) });
        setErrorMsg(friendlyError(err));
        endRecordingUi();
        await finishDictation(generation);
        await showBriefly(2000);
      }
    });

    /**
     * Change the selected text as the spoken instruction says, and paste the
     * result over the selection. The selection is the "original" in history.
     */
    const runTransform = async (
      id: number,
      generation: number | null,
      selection: { text: string | null; error: string | null },
      instruction: string,
      result: SttResult | null,
      app: ForegroundApp | null,
      durationMs: number,
      peak: number | undefined,
    ) => {
      const disk = settingsForApp((await loadSettingsFromDisk()) ?? defaultSettings, app);
      const toggle = disk.hotkeyMode === "toggle";
      /** Kept in History as "not changed", so the attempt isn't lost. */
      const keep = (reason: string) => {
        if (!result || !selection.text) return;
        invoke("history_add", {
          entry: {
            text: selection.text,
            raw: instruction,
            original: selection.text,
            enhanced: null,
            kind: "transform",
            note: reason,
            engine: result.engine,
            model: result.model,
            language: result.language,
            translated: false,
            app: app ? appName(app) : null,
            appId: app?.id ?? null,
            durationMs,
          },
          audioId: null,
        }).catch((err) => log.warn("Overlay", "Adding to history failed:", err));
      };
      const fail = async (message: string, kept?: string) => {
        if (!session.isCurrent(id)) return;
        session.cancel();
        setAiTask(null);
        setHeard("");
        await finishDictation(generation);
        if (kept) keep(kept);
        report(generation, { result: "error", kind: "transform", error: message, peak });
        setErrorMsg(message);
        await showBriefly(3000);
      };
      if (selection.error) return fail(selection.error);
      if (!selection.text) return fail("No selected text found. Select some text, then try again");
      if (!instruction.trim()) {
        return fail(
          toggle
            ? "Didn't hear what to change. Try again, and speak before you press the hotkey again"
            : "Didn't hear what to change. Try again, and speak while you hold the hotkey",
        );
      }
      // Escape may have come while the selection was being copied
      if (!session.isCurrent(id)) return;
      setHeard(instruction);
      setAiTask("changing");
      const changed = await transformText(selection.text, instruction, disk);
      if (!session.isCurrent(id)) return;
      setAiTask(null);
      if ("error" in changed) {
        const reason = transformErrorReason(changed.error);
        return fail(`Text not changed: ${reason}`, `Not changed: ${reason}`);
      }
      // A pasted line break runs a command in a terminal
      if (appIsTerminal(app)) changed.text = changed.text.replace(/\s*\n+\s*/g, " ").trim();
      // The AI may keep the text when the instruction doesn't fit it: don't paste the same thing back
      if (changed.text.trim() === selection.text.trim()) {
        session.cancel();
        setHeard("");
        await finishDictation(generation);
        keep("The AI left the text as it was");
        report(generation, { result: "error", kind: "transform", error: "The AI left the text as it was", peak });
        offerNotice({ text: "The AI left the text as it was. Try saying it differently", tone: "prompt", priority: NOTICE.delivery });
        await showBriefly(3000);
        return;
      }
      setHeard("");

      session.cancel();
      await finishDictation(generation);
      if (result) {
        invoke("history_add", {
          entry: {
            text: changed.text,
            raw: instruction,
            original: selection.text,
            enhanced: null,
            kind: "transform",
            engine: result.engine,
            model: result.model,
            language: result.language,
            translated: false,
            app: app ? appName(app) : null,
            appId: app?.id ?? null,
            durationMs,
          },
          audioId: null,
        }).catch((err) => log.warn("Overlay", "Adding to history failed:", err));
      }
      // Replace the selection: always pasted, whatever the auto-paste setting
      try {
        await getCurrentWebviewWindow().hide();
      } catch { /* ignore */ }
      let outcome: InsertOutcome | null = null;
      try {
        outcome = await invoke<InsertOutcome>("insert_text", {
          text: changed.text,
          autoPaste: true,
          restoreClipboard: disk.restoreClipboard ?? true,
          restoreMs: disk.clipboardRestoreMs ?? null,
        });
      } catch (err: any) {
        log.error("Overlay", "Pasting the changed text failed:", err?.message || String(err));
      }
      // Delivered (Escape can no longer take it back), even if a new dictation is already showing
      if (outcome === null) report(generation, { result: "error", kind: "transform", error: "Couldn't paste the changed text", peak });
      else report(generation, { result: "delivered", kind: "transform", outcome, text: changed.text, peak });
      if (session.current() !== null) return;
      const paste = IS_MAC ? "⌘V" : "Ctrl+V";
      if (outcome === null) {
        setErrorMsg("Couldn't paste the changed text");
        await showBriefly(2500);
      } else if (outcome === "pasteUnavailable" || outcome === "pasteNotSeen") {
        setShowCopied(true);
        setNotice({ text: `The changed text is on the clipboard. Press ${paste}`, tone: "warn", priority: NOTICE.delivery });
        await showBriefly(3000);
      } else {
        await hideOverlay(0);
      }
    };

    // Local engine live preview: Rust transcribes the recording so far
    const unlistenLive = listen<{ generation: number; text: string }>("live-transcript", (event) => {
      if (recordingId !== null && event.payload.generation === currentGeneration) setLiveText(event.payload.text);
    });

    const unlistenStop = listen("recording-stop", async () => {
      log.debug("Overlay", "recording-stop event received");
      const id = session.current();
      const generation = currentGeneration;
      if (id === null) return;
      const durationMs = startedAt ? Date.now() - startedAt : 0;
      const kind = currentKind;
      const app = currentApp;
      endRecordingUi();
      // Read now: a dictation started after this one's delivery resets it
      const peak = audioLevelMonitor.peak;
      // Transform: copy the selection while the instruction is transcribed
      const selection =
        kind === "transform"
          ? invoke<string | null>("selection_capture").then(
              (text) => ({ text, error: null as string | null }),
              (err) => ({ text: null, error: String(err) }),
            )
          : null;
      await startPromise;
      if (!session.isCurrent(id)) return;

      let text = "";
      let result: SttResult | null = null;
      let stopError: string | null = null;
      try {
        log.debug("Overlay", "Stopping STT...");
        result = await sttRef.current.stop();
        text = result.text;
        log.debug("Overlay", "STT result:", text ? `"${text.slice(0, 50)}"` : "(empty)");
      } catch (err: any) {
        log.error("Overlay", "STT stop failed:", err?.message || String(err));
        stopError = friendlyError(err);
      }
      if (!session.isCurrent(id)) {
        log.debug("Overlay", "Dictation was cancelled; dropping its result");
        return;
      }

      if (selection) {
        await runTransform(id, generation, await selection, text, result, app, durationMs, peak);
        return;
      }

      if (!text) {
        log.debug("Overlay", "No text, hiding overlay");
        session.cancel();
        // Shown as before (the overlay just hides); the report says why there was no text
        report(generation, stopError ? { result: "error", kind: "dictation", error: stopError, peak } : { result: "empty", kind: "dictation", peak });
        await finishDictation(generation);
        await hideOverlay(0);
        return;
      }

      // This app's rule (Settings → Apps) on top of the global settings
      const diskSettings = settingsForApp((await loadSettingsFromDisk()) ?? defaultSettings, app);

      // Replacement rules, then AI cleanup and translation when they are on
      const processed = await postProcess(text, diskSettings, {
        language: result?.language,
        terminal: appIsTerminal(app),
        onAi: (task) => {
          if (session.isCurrent(id)) setAiTask(task);
        },
      });
      if (!session.isCurrent(id)) return;
      const raw = text;
      text = processed.text;
      if (!text) {
        log.debug("Overlay", "Nothing left after replacement rules, hiding overlay");
        session.cancel();
        report(generation, { result: "empty", kind: "dictation", peak });
        await finishDictation(generation);
        await hideOverlay(0);
        return;
      }

      setFinalTranscript(text);
      // The text is delivered from here on: Escape can't take it back, so give
      // Escape back to the user now rather than after the paste and restore
      session.cancel();
      await finishDictation(generation);

      const autoPaste = diskSettings.autoPaste;
      // Into history (and ready for paste-last) whether or not the paste works
      if (result) {
        invoke("history_add", {
          entry: {
            text,
            raw,
            original: processed.original,
            enhanced: processed.enhanced,
            engine: result.engine,
            model: result.model,
            language: result.language,
            translated: processed.translated,
            targetLanguage: processed.translatedTo,
            app: app ? appName(app) : null,
            appId: app?.id ?? null,
            note: processed.aiError ? `AI didn't work: ${processed.aiError}` : processed.aiSkipped ? "AI isn't set up" : null,
            durationMs,
          },
          audioId: result.audioId,
        }).catch((err) => log.warn("Overlay", "Adding to history failed:", err));
      }

      if (autoPaste && session.current() === null) {
        // Out of the way of the app being typed into before the paste keys go out
        try {
          await getCurrentWebviewWindow().hide();
        } catch { /* ignore */ }
      }
      let outcome: InsertOutcome | null = null;
      try {
        outcome = await invoke<InsertOutcome>("insert_text", {
          text,
          autoPaste,
          restoreClipboard: diskSettings.restoreClipboard ?? true,
          restoreMs: diskSettings.clipboardRestoreMs ?? null,
        });
        log.debug("Overlay", `Inserted: ${outcome}`);
      } catch (err: any) {
        log.error("Overlay", "Inserting the text failed:", err?.message || String(err));
      }
      // Delivered (Escape can no longer take it back), even if a new dictation is already showing
      if (outcome === null) report(generation, { result: "error", kind: "dictation", error: "Couldn't copy the text", peak });
      else report(generation, { result: "delivered", kind: "dictation", outcome, text, peak });

      // A new dictation may already be showing; leave its overlay alone
      if (session.current() !== null) return;
      if (outcome === null) {
        setErrorMsg("Couldn't copy the text");
        await showBriefly(2500);
        return;
      }
      setShowCopied(true);
      const pasted = outcome === "pasted" || outcome === "pastedNotRestored";
      setDeliveredWord(pasted ? "Pasted" : "Copied");
      // AI was wanted but didn't happen: say so, even after an auto-paste
      const translating = Boolean(enhanceOptions(diskSettings)?.translateTo);
      const asSpoken = pasted ? "Pasted as spoken" : "Copied as spoken";
      const aiFailed = processed.aiError
        ? `${asSpoken}: ${translating ? "translation" : "AI cleanup"} didn't work this time`
        : processed.aiSkipped
          ? `${translating ? "Not translated" : "Not cleaned up"}: AI isn't set up (Settings → AI)`
          : null;
      const addDeliveryNotice = (text: string) => offerNotice({ text, tone: "warn", priority: NOTICE.delivery });
      if (aiFailed) addDeliveryNotice(aiFailed);
      const choosing = diskSettings.languageMode !== "fixed" && (diskSettings.languages?.length ?? 0) > 1;
      setLangBadge(choosing && result ? result.language.toUpperCase() : null);
      const paste = IS_MAC ? "⌘V" : "Ctrl+V";
      if ((outcome === "pasted" || outcome === "pastedNotRestored") && aiFailed) {
        // Pasted, but not what the user asked for: show why (the overlay never takes focus)
        await showBriefly(2500);
      } else if (outcome === "pasted" || outcome === "pastedNotRestored") {
        // Pasted: the overlay is already out of the way; don't bring it back over the app
        await hideOverlay(0);
      } else if (outcome === "pasteUnavailable") {
        // The text is on the clipboard; say how to paste it
        addDeliveryNotice(IS_MAC ? `Grant Accessibility access to auto-paste. Press ${paste} for now` : `Couldn't paste. Press ${paste}`);
        await showBriefly(3000);
      } else if (outcome === "pasteNotSeen") {
        addDeliveryNotice(`If nothing was pasted, press ${paste}`);
        await showBriefly(2500);
      } else {
        await showBriefly(aiFailed ? 2500 : 1200);
      }
    });

    // Escape: drop the recording (or the transcription in progress) without pasting
    // The local engine found the language: show it while the text is transcribed
    const unlistenLanguage = listen<string>("dictation-language", (event) => {
      if (showLanguage && session.current() !== null) setLangBadge(event.payload.toUpperCase());
    });

    // Esc sends no payload; Rust's watchdog sends { reason: "timeout" }
    const unlistenCancel = listen<{ reason?: string } | null>("recording-cancel", async (event) => {
      const timedOut = event.payload?.reason === "timeout";
      log.info("Overlay", timedOut ? "Dictation ended by the watchdog" : "Dictation cancelled");
      const generation = currentGeneration;
      if (session.current() === null) return;
      session.cancel();
      // A stuck dictation is a failure, not a cancel (the overlay looks the same either way)
      report(
        generation,
        timedOut
          ? { result: "error", kind: reportKind(currentKind), error: "Speech to text didn't finish in time", peak: audioLevelMonitor.peak }
          : { result: "cancelled", kind: reportKind(currentKind), peak: audioLevelMonitor.peak },
      );
      endRecordingUi();
      setAiTask(null);
      sttRef.current.cancel();
      await finishDictation(generation);
      await hideOverlay(0);
    });

    // The local recorder couldn't start (no microphone, device busy, ...).
    // Rust has already ended the dictation.
    const unlistenError = listen<{ message: string; generation?: number; kind?: "dictate" | "transform" }>("recording-error", async (event) => {
      log.error("Overlay", "Recording failed to start:", event.payload.message);
      // No recording-start came for this dictation; a running one (there shouldn't be) is over too
      if (session.current() !== null && currentGeneration !== (event.payload.generation ?? null)) {
        report(currentGeneration, { result: "cancelled", kind: reportKind(currentKind) });
      }
      session.cancel();
      endRecordingUi();
      const message = friendlyError(new Error(event.payload.message));
      report(event.payload.generation ?? null, { result: "error", kind: reportKind(event.payload.kind ?? "dictate"), error: message });
      setErrorMsg(message);
      await releaseMics();
      await showBriefly(2500);
    });

    // The paste-last and paste-original hotkeys: the app being typed into still
    // has focus, so paste. The original is the dictation before AI and translation.
    const pasteFromHistory = async (which: "text" | "original") => {
      if (session.current() !== null) return; // not over a dictation in progress
      let entry: HistoryEntry | null = null;
      try {
        entry = await invoke<HistoryEntry | null>("history_last");
      } catch (err) {
        log.warn("Overlay", "history_last failed:", err);
      }
      if (!entry) {
        setErrorMsg("Nothing to paste yet");
        await showBriefly(1500);
        return;
      }
      const disk = (await loadSettingsFromDisk()) ?? defaultSettings;
      let outcome: InsertOutcome | null = null;
      try {
        outcome = await invoke<InsertOutcome>("insert_text", {
          text: which === "original" ? entry.original || entry.text : entry.text,
          autoPaste: true,
          restoreClipboard: disk.restoreClipboard ?? true,
          restoreMs: disk.clipboardRestoreMs ?? null,
        });
        log.debug("Overlay", `Paste ${which}: ${outcome}`);
      } catch (err: any) {
        log.error("Overlay", `Paste ${which} failed:`, err?.message || String(err));
      }
      if (session.current() !== null) return;
      const paste = IS_MAC ? "⌘V" : "Ctrl+V";
      if (outcome === null) {
        setErrorMsg("Couldn't paste the text");
        await showBriefly(2500);
      } else if (outcome === "pasteUnavailable") {
        setShowCopied(true);
        setNotice({ text: IS_MAC ? `Grant Accessibility access to auto-paste. Press ${paste} for now` : `Couldn't paste. Press ${paste}`, tone: "warn", priority: NOTICE.delivery });
        await showBriefly(3000);
      } else if (outcome === "pasteNotSeen") {
        setShowCopied(true);
        setNotice({ text: `If nothing was pasted, press ${paste}`, tone: "warn", priority: NOTICE.delivery });
        await showBriefly(2500);
      }
    };
    const unlistenPasteLast = listen("paste-last", () => pasteFromHistory("text"));
    const unlistenPasteOriginal = listen("paste-original", () => pasteFromHistory("original"));

    const unlistenAutoPaste = listen("toggle-auto-paste", async () => {
      log.debug("Overlay", "toggle-auto-paste event received");
      try {
        const newValue = await toggleAutoPaste();
        log.info("Overlay", `Auto-paste toggled: ${newValue ? "on" : "off"}`);

        // Notify other windows (Settings) about the change
        emit("auto-paste-changed", { value: newValue }).catch(() => {});

        // Show the indicator briefly
        setAutoPasteFlash(newValue);

        // Sync theme from disk for the indicator
        try {
          const disk = await loadSettingsFromDisk();
          if (disk?.theme) {
            document.documentElement.setAttribute("data-theme", disk.theme);
            setColor(disk.theme);
          }
        } catch { /* ignore */ }

        const win = getCurrentWebviewWindow();
        // Restore position before showing
        try {
          const pos = await loadOverlayPosition();
          if (pos) {
            await win.setPosition(new PhysicalPosition(pos.x, pos.y));
          } else {
            await win.center();
          }
        } catch { /* ignore */ }
        setVisible(true);
        setFading(false);
        await win.show();

        // Clear any previous auto-paste hide timer
        if (autoPasteTimerRef.current) {
          clearTimeout(autoPasteTimerRef.current);
        }

        autoPasteTimerRef.current = setTimeout(async () => {
          setFading(true);
          await new Promise((r) => setTimeout(r, 400));
          setAutoPasteFlash(null);
          setVisible(false);
          setFading(false);
          try {
            await getCurrentWebviewWindow().hide();
          } catch { /* ignore */ }
        }, 1200);
      } catch (err) {
        log.error("Overlay", "Failed to toggle auto-paste:", err);
      }
    });

    return () => {
      unlistenStart.then((fn) => fn());
      unlistenStop.then((fn) => fn());
      unlistenCancel.then((fn) => fn());
      unlistenError.then((fn) => fn());
      unlistenAutoPaste.then((fn) => fn());
      unlistenPasteLast.then((fn) => fn());
      unlistenPasteOriginal.then((fn) => fn());
      unlistenLive.then((fn) => fn());
      unlistenLanguage.then((fn) => fn());
      if (timerRef.current) clearInterval(timerRef.current);
      if (autoPasteTimerRef.current) clearTimeout(autoPasteTimerRef.current);
    };
    // Only run once on mount — refs handle the latest values
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devMode]);

  if (!visible && !devMode) return null;

  // Auto-paste flash indicator (shown briefly on Alt+Shift+V toggle)
  if (autoPasteFlash !== null && !isRecording) {
    return (
      <div
        className={`flex items-center justify-center w-full h-full ${
          fading ? "animate-fade-out-down" : "animate-fade-in-up"
        }`}
      >
        <div
          onMouseDown={handleDragStart}
          className="glass flex items-center gap-2 px-4 py-1.5 rounded-full cursor-grab active:cursor-grabbing"
        >
          <IconClipboardText size={16} className="shrink-0 text-[var(--color-accent)]" />
          <span className="text-xs font-medium text-white/90 whitespace-nowrap">
            Auto-paste {autoPasteFlash ? "on" : "off"}
          </span>
        </div>
      </div>
    );
  }

  const notice: Notice | null = devMode ? (devNotice ? { text: devNotice, tone: devNoticeTone ?? "warn", priority: 1 } : null) : noticeState;
  const liveText = devMode ? devLiveText ?? "" : liveTextState;
  const langBadge = devMode ? devLangBadge ?? null : langBadgeState;
  const heardText = devMode ? devHeard ?? "" : heard;
  const developer = devMode ? devDeveloper ?? false : devOn;
  const delivered = devMode ? (devPasted ? "Pasted" : "Copied") : deliveredWord;
  const error = devMode ? devErrorMsg : errorMsg;
  const copied = devMode ? devShowCopied : showCopied;
  const active = (isRecording || aiTask !== null) && !error;
  // Keep the last word while the caption slides out after the AI is done
  if (aiTask) aiWordRef.current = aiTask === "polishing" ? "Polishing" : aiTask === "changing" ? "Changing" : "Translating";
  const aiWord = aiWordRef.current;
  const effect = OVERLAY_EFFECTS[devMode ? devOverlayTheme ?? "equalizer" : overlayTheme];
  // The pill has room to say what is changing
  const aiPillText = aiWord === "Changing" ? "Changing your text" : aiWord;
  // The heard instruction while changing text, else the live words while recording
  const topLine =
    aiTask === "changing" && heardText ? (
      <LiveLine text={heardText} quiet />
    ) : isRecording && liveText ? (
      <LiveLine text={liveText} badge={effect?.panel ? langBadge : null} />
    ) : null;
  /**
   * The lines above and below the pill, on their own layer above theme
   * canvases (the overlay's fade animation would otherwise keep them under).
   */
  const textLayer = (extra: React.ReactNode) =>
    notice || topLine || extra ? (
      <div className={`pointer-events-none absolute inset-0 z-[60] ${fading ? "animate-fade-out-down" : "animate-fade-in-up"}`}>
        {extra}
        {topLine}
        {notice && <OverlayNotice notice={notice} />}
      </div>
    ) : null;
  const devGlyph = developer ? (
    <span aria-label="Developer mode" title="Developer mode" className="shrink-0 text-[var(--color-accent-light)]">
      <IconCode size={14} />
    </span>
  ) : null;
  const showTimer = devMode ? devShowTimer ?? false : timerSetting;

  // A panel theme is the overlay itself, and says translating and copied in its
  // own style; errors still use the pill so they stay legible
  // ...and a notice too: the panel would cover it
  if (effect?.panel && !error && !notice) {
    const message = copied ? "copied" : aiTask && !isRecording ? "translating" : undefined;
    return (
      <>
      {textLayer(
        // The badge rides in the live line when there is one
        (langBadge || developer) && !(isRecording && liveText) ? (
          <span className="absolute top-1.5 right-2 flex items-center gap-1 px-1.5 rounded bg-black/50 text-[10px] font-semibold tracking-wide text-white/90">
            {devGlyph}
            {langBadge && <span aria-label={`Language ${langBadge}`}>{langBadge}</span>}
          </span>
        ) : null,
      )}
      <div
        onMouseDown={handleDragStart}
        role="status"
        aria-live="polite"
        className={`relative w-full h-full cursor-grab active:cursor-grabbing select-none ${
          fading ? "animate-fade-out-down" : "animate-fade-in-up"
        }`}
      >
        <span className="sr-only">{isRecording ? "Recording" : message === "copied" ? delivered : message === "translating" ? aiPillText : "Transcribing"}</span>
        <SpecialIndicator effect={effect} palette={paletteFor(color)} isRecording={isRecording} isSpeaking={isSpeaking} message={message} caption={aiWord} />
      </div>
      </>
    );
  }

  return (
    <>
    {!error && textLayer(null)}
    <div
      className={`relative flex items-center justify-center w-full h-full ${
        fading ? "animate-fade-out-down" : "animate-fade-in-up"
      }`}
    >
      <div
        onMouseDown={handleDragStart}
        role="status"
        aria-live="polite"
        className="glass flex items-center justify-center gap-2 min-h-[44px] max-w-[280px] px-3 rounded-full transition-[border-color,box-shadow] duration-300 cursor-grab active:cursor-grabbing select-none"
        style={{
          minWidth: 120,
          // A solid stroke in the theme color while active
          ...(active
            ? { borderColor: "var(--color-accent)", borderWidth: "1.5px", boxShadow: "0 4px 20px rgba(0,0,0,0.5)" }
            : {}),
        }}
      >
        {error ? (
          <div className="flex items-center gap-2 py-2 pl-0.5 pr-1">
            <IconAlertCircle size={17} className="shrink-0 text-red-400" />
            <span className="text-xs leading-snug text-red-200 line-clamp-2">{error}</span>
          </div>
        ) : copied ? (
          <div className="flex items-center gap-2 pr-1">
            <CheckmarkIndicator />
            <span className="text-xs font-medium text-white/90">{delivered}</span>
            {langBadge && (
              <span aria-label={`Language ${langBadge}`} className="px-1.5 rounded bg-white/[0.1] text-[10px] font-semibold tracking-wide text-white/80">
                {langBadge}
              </span>
            )}
          </div>
        ) : aiTask ? (
          <div className="flex items-center gap-2 pr-1">
            <IconLoader2 size={15} className="animate-spin text-[var(--color-accent-light)]" />
            <span className="text-xs text-zinc-200 whitespace-nowrap">{aiPillText}…</span>
          </div>
        ) : (
          <>
            {devGlyph}
            {langBadge && (
              <span aria-label={`Language ${langBadge}`} className="px-1.5 rounded bg-white/[0.1] text-[10px] font-semibold tracking-wide text-white/80">
                {langBadge}
              </span>
            )}
            {effect ? (
              <SpecialIndicator
                effect={effect}
                palette={paletteFor(color)}
                isRecording={isRecording}
                isSpeaking={isSpeaking}
                wide={!showTimer}
              />
            ) : (
              <WaveIndicator isRecording={isRecording} isSpeaking={isSpeaking} bars={showTimer ? 9 : 13} />
            )}
            {showTimer && (
              <span
                className={`text-[11px] font-medium tabular-nums transition-colors ${
                  isRecording ? "text-zinc-200" : "text-zinc-400"
                }`}
              >
                {formatDuration(recordingDuration)}
              </span>
            )}
          </>
        )}
      </div>
    </div>
    </>
  );
}
