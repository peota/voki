/** Result of the insert_text command (same union as in the overlay). */
export type InsertOutcome = "copied" | "pasted" | "pastedNotRestored" | "pasteNotSeen" | "pasteUnavailable";

export type CheckId = "hotkey" | "microphone" | "transcription" | "pasting";
export type CheckState = "pending" | "running" | "ok" | "failed";

/** How one dictation ended, as the overlay reports it. */
export interface DictationReport {
  generation: number;
  result: "delivered" | "empty" | "error" | "cancelled";
  /** Transform reports are ignored: Try it tests dictation. */
  kind?: "dictation" | "transform";
  outcome?: InsertOutcome;
  text?: string;
  error?: string;
  /** Highest mic level seen, 0 to 1. */
  peak?: number;
}

/**
 * What the test component feeds the reducer. It sends `boxTimeout` about 3 s
 * after a delivered report, so a paste that never reaches the box fails.
 */
export type TestEvent =
  | { type: "started"; generation: number }
  | { type: "stopped" }
  | { type: "report"; report: DictationReport }
  | { type: "boxReceived"; text: string }
  | { type: "boxTimeout" }
  | { type: "micError"; message: string }
  | { type: "idleTimeout" }
  /** Speech to text has taken too long (the component's deadline after the stop). */
  | { type: "transcribeTimeout" }
  | { type: "reset" };

/** The detail of a transcription that ran past the test's deadline. */
export const TRANSCRIBE_TIMEOUT_DETAIL = "Speech to text is taking too long";

export type Failure = {
  check: CheckId;
  reason:
    | "silent"
    | "micBlocked"
    | "micMissing"
    | "micBusy"
    | "micUnusable"
    | "hotkeyIdle"
    | "transcribeError"
    | "pasteNotSeen"
    | "pasteUnavailable"
    | "accessibility";
  detail?: string;
};

export interface TestState {
  phase: "waiting" | "listening" | "transcribing" | "passed" | "failed";
  checks: Record<CheckId, CheckState>;
  /** Set only when something failed. */
  failure: Failure | null;
  /** Not a failure: the text is on the clipboard and the user pastes it. */
  hint: "copiedOnly" | null;
  /** The dictated text. */
  text: string;
  /** Last thing the box received during this attempt (it may beat the report). */
  boxText: string;
  /** Text was delivered; pasting passes only when the box receives it. */
  awaitingBox: boolean;
  /** The dictation this attempt is about, once started. */
  generation: number | null;
  mac: boolean;
}

const CHECK_ORDER: CheckId[] = ["hotkey", "microphone", "transcription", "pasting"];

/** Below this peak an empty dictation means the mic heard nothing. */
const SOUND_PEAK = 0.02;

export function createTestState(opts: { mac: boolean }): TestState {
  return {
    phase: "waiting",
    checks: { hotkey: "pending", microphone: "pending", transcription: "pending", pasting: "pending" },
    failure: null,
    hint: null,
    text: "",
    boxText: "",
    awaitingBox: false,
    generation: null,
    mac: opts.mac,
  };
}

export const initialTestState: TestState = createTestState({ mac: false });

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

/** The box got the dictated text (case-sensitive, spacing ignored); typing doesn't count. */
function boxHas(received: string, dictated: string): boolean {
  const want = collapse(dictated);
  return want !== "" && collapse(received).includes(want);
}

function fail(state: TestState, failure: Failure): TestState {
  return {
    ...state,
    phase: "failed",
    checks: { ...state.checks, [failure.check]: "failed" },
    failure,
    hint: null,
    awaitingBox: false,
  };
}

function pass(state: TestState): TestState {
  return {
    ...state,
    phase: "passed",
    checks: { ...state.checks, pasting: "ok" },
    failure: null,
    hint: null,
    awaitingBox: false,
  };
}

/** The key press reached Voki. */
const hotkeyOk = (state: TestState): TestState => ({ ...state, checks: { ...state.checks, hotkey: "ok" } });

/** Microphone errors are matched by words, like the overlay's friendlyError. */
export function isMicMessage(msg: string): boolean {
  return /microphone|permission|NotAllowed|NotFound|NotReadable|Overconstrained/i.test(msg);
}

export type MicReason = "micBlocked" | "micMissing" | "micBusy" | "micUnusable";

export function micReason(msg: string): MicReason {
  if (/No microphone|not found|NotFound|Overconstrained/i.test(msg)) return "micMissing";
  // Only a denied permission is fixed in the OS privacy settings (E_ACCESSDENIED reads "Access is denied")
  if (/permission|denied|NotAllowed/i.test(msg)) return "micBlocked";
  // Held by another app, or not answering (asleep, a stuck driver)
  if (/didn't respond|busy|in use|exclusive|NotReadable/i.test(msg)) return "micBusy";
  // Any other device error (an unsupported sample format, say)
  return "micUnusable";
}

function onReport(state: TestState, r: DictationReport): TestState {
  // Already passed: a later report doesn't undo it
  if (state.phase === "passed") return state;
  if (r.kind === "transform") return state;
  // Only the dictation this attempt started (before any start, or after Try again, none is)
  if (state.generation === null || r.generation !== state.generation) return state;

  if (r.result === "cancelled") {
    const fresh = createTestState({ mac: state.mac });
    return { ...fresh, checks: { ...fresh.checks, hotkey: state.checks.hotkey } };
  }

  const s = hotkeyOk(state);
  if (r.result === "empty" || (r.result === "delivered" && !r.text?.trim())) {
    if ((r.peak ?? 0) >= SOUND_PEAK) {
      return fail(
        { ...s, checks: { ...s.checks, microphone: "ok" } },
        { check: "transcription", reason: "transcribeError", detail: "Heard sound but no words" },
      );
    }
    return fail(s, { check: "microphone", reason: "silent" });
  }
  if (r.result === "error") {
    const msg = r.error ?? "";
    // Before the mic words: the Accessibility message also says "permission"
    if (msg.includes("Accessibility")) {
      return fail(
        { ...s, checks: { ...s.checks, microphone: "ok", transcription: "ok" } },
        { check: "pasting", reason: "accessibility", detail: msg },
      );
    }
    // insert_text itself failed: the words were heard, putting them in place wasn't
    if (/^Couldn't (copy|paste)/.test(msg)) {
      return fail(
        { ...s, checks: { ...s.checks, microphone: "ok", transcription: "ok" } },
        { check: "pasting", reason: "pasteUnavailable", detail: msg },
      );
    }
    if (isMicMessage(msg)) return fail(s, { check: "microphone", reason: micReason(msg), detail: msg });
    return fail(
      { ...s, checks: { ...s.checks, microphone: "ok" } },
      { check: "transcription", reason: "transcribeError", detail: msg },
    );
  }

  // Delivered with text
  const heard: TestState = {
    ...s,
    checks: { ...s.checks, microphone: "ok", transcription: "ok", pasting: "running" },
    text: r.text ?? "",
    failure: null,
    hint: null,
    awaitingBox: true,
  };
  // The paste can land before the report crosses windows
  if (boxHas(heard.boxText, heard.text)) return pass(heard);
  switch (r.outcome) {
    case "pasteNotSeen":
      // A late boxReceived still passes it
      return fail(heard, { check: "pasting", reason: "pasteNotSeen" });
    case "pasteUnavailable":
      // On macOS Voki can't send keys without Accessibility
      return fail(heard, { check: "pasting", reason: state.mac ? "accessibility" : "pasteUnavailable" });
    case "copied":
      return { ...heard, hint: "copiedOnly" };
    default:
      return heard;
  }
}

export function testReducer(state: TestState, event: TestEvent): TestState {
  switch (event.type) {
    case "reset": {
      // Try again: a hotkey that already worked stays proven, so waiting isn't a hotkey problem
      const fresh = createTestState({ mac: state.mac });
      if (state.checks.hotkey !== "ok") return fresh;
      return { ...fresh, checks: { ...fresh.checks, hotkey: "ok" } };
    }
    case "started": {
      // The test is done; another dictation (into another app, say) doesn't undo it
      if (state.phase === "passed") return state;
      // A new attempt: only the hotkey is known to work
      const fresh = createTestState({ mac: state.mac });
      return {
        ...fresh,
        phase: "listening",
        checks: { ...fresh.checks, hotkey: "ok", microphone: "running" },
        generation: event.generation,
      };
    }
    case "stopped":
      return state.phase === "listening" ? { ...state, phase: "transcribing" } : state;
    case "idleTimeout":
      if (state.phase !== "waiting" || state.checks.hotkey === "ok") return state;
      return fail(state, { check: "hotkey", reason: "hotkeyIdle" });
    case "transcribeTimeout": {
      const working = state.phase === "transcribing" || state.phase === "listening";
      if (!working || state.generation === null || state.checks.transcription === "ok") return state;
      // Whether the microphone worked isn't known: no spinner left on it
      const microphone = state.checks.microphone === "running" ? "pending" : state.checks.microphone;
      return fail(
        { ...state, checks: { ...state.checks, microphone } },
        { check: "transcription", reason: "transcribeError", detail: TRANSCRIBE_TIMEOUT_DETAIL },
      );
    }
    case "micError":
      return fail(hotkeyOk(state), { check: "microphone", reason: micReason(event.message), detail: event.message });
    case "report":
      return onReport(state, event.report);
    case "boxReceived": {
      if (state.phase === "passed") return state;
      const s = { ...state, boxText: event.text };
      // Counts only after Voki delivered text, or as a late paste after a paste failure
      const latePaste = state.phase === "failed" && state.failure?.check === "pasting";
      if ((state.awaitingBox || latePaste) && boxHas(event.text, state.text)) return pass(s);
      return s;
    }
    case "boxTimeout":
      // Copied-only waits for the user however long they take
      if (!state.awaitingBox || state.hint === "copiedOnly" || state.checks.pasting !== "running") return state;
      return fail(state, { check: "pasting", reason: "pasteNotSeen" });
  }
}

/** The first check that failed and is still failed, if any. */
export function unresolved(state: TestState): CheckId | null {
  return CHECK_ORDER.find((id) => state.checks[id] === "failed") ?? null;
}
