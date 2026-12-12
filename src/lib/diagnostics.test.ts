import { describe, expect, it } from "vitest";
import {
  createTestState,
  initialTestState,
  testReducer,
  unresolved,
  type DictationReport,
  type TestEvent,
  type TestState,
} from "./diagnostics";

function runFrom(start: TestState, ...events: TestEvent[]): TestState {
  return events.reduce(testReducer, start);
}

function run(...events: TestEvent[]): TestState {
  return runFrom(initialTestState, ...events);
}

const started: TestEvent = { type: "started", generation: 1 };

const report = (r: Partial<DictationReport>): TestEvent => ({
  type: "report",
  report: { generation: 1, result: "delivered", ...r },
});

describe("test dictation checks", () => {
  it("passes all four checks on start → delivered → boxReceived", () => {
    const listening = run(started);
    expect(listening.phase).toBe("listening");
    expect(listening.checks.hotkey).toBe("ok");
    expect(listening.checks.microphone).toBe("running");

    const delivered = testReducer(listening, report({ outcome: "pasted", text: "Hello there" }));
    expect(delivered.checks).toMatchObject({ microphone: "ok", transcription: "ok", pasting: "running" });
    expect(delivered.awaitingBox).toBe(true);
    expect(delivered.text).toBe("Hello there");

    const passed = testReducer(delivered, { type: "boxReceived", text: "Hello there" });
    expect(passed.phase).toBe("passed");
    expect(passed.checks).toEqual({ hotkey: "ok", microphone: "ok", transcription: "ok", pasting: "ok" });
    expect(passed.awaitingBox).toBe(false);
    expect(passed.failure).toBeNull();
  });

  it("passes when the paste lands before the report", () => {
    const s = run(started, { type: "boxReceived", text: "Hello  there" }, report({ outcome: "pasted", text: "Hello there" }));
    expect(s.phase).toBe("passed");
    expect(s.checks.pasting).toBe("ok");
  });

  it("matches the dictated text inside the box's full value", () => {
    const s = run(started, report({ outcome: "pasted", text: "Hello there" }), {
      type: "boxReceived",
      text: "Some text first. Hello\nthere",
    });
    expect(s.phase).toBe("passed");
  });

  it("stopped moves listening to transcribing", () => {
    expect(run(started, { type: "stopped" }).phase).toBe("transcribing");
    expect(run({ type: "stopped" }).phase).toBe("waiting");
  });

  it("empty report fails the microphone as silent", () => {
    const s = run(started, report({ result: "empty", peak: 0 }));
    expect(s.phase).toBe("failed");
    expect(s.checks.microphone).toBe("failed");
    expect(s.failure).toMatchObject({ check: "microphone", reason: "silent" });
    expect(run(started, report({ result: "empty" })).failure).toMatchObject({ reason: "silent" });
  });

  it("empty report with sound fails transcription instead", () => {
    const s = run(started, report({ result: "empty", peak: 0.2 }));
    expect(s.checks.microphone).toBe("ok");
    expect(s.checks.transcription).toBe("failed");
    expect(s.failure).toEqual({ check: "transcription", reason: "transcribeError", detail: "Heard sound but no words" });
  });

  it("pasteNotSeen with no box input fails pasting", () => {
    const s = run(started, report({ outcome: "pasteNotSeen", text: "Hello" }));
    expect(s.phase).toBe("failed");
    expect(s.checks).toMatchObject({ microphone: "ok", transcription: "ok", pasting: "failed" });
    expect(s.failure).toMatchObject({ check: "pasting", reason: "pasteNotSeen" });
    // A paste that lands late still counts
    const late = testReducer(s, { type: "boxReceived", text: "Hello" });
    expect(late.phase).toBe("passed");
    expect(late.failure).toBeNull();
  });

  it("typing in the box doesn't count as the paste", () => {
    const s = run(started, report({ outcome: "pasteNotSeen", text: "Hello" }), { type: "boxReceived", text: "x" });
    expect(s.phase).toBe("failed");
    expect(s.checks.pasting).toBe("failed");
    const waiting = run(started, report({ outcome: "pasted", text: "Hello" }), { type: "boxReceived", text: "hello" });
    expect(waiting.checks.pasting).toBe("running");
  });

  it("pasteUnavailable fails pasting, as accessibility on macOS", () => {
    const s = run(started, report({ outcome: "pasteUnavailable", text: "Hello" }));
    expect(s.failure).toMatchObject({ check: "pasting", reason: "pasteUnavailable" });
    expect(s.checks.pasting).toBe("failed");
    const mac = runFrom(createTestState({ mac: true }), started, report({ outcome: "pasteUnavailable", text: "Hello" }));
    expect(mac.failure).toMatchObject({ check: "pasting", reason: "accessibility" });
  });

  it("boxTimeout fails pasting when the text never arrived", () => {
    const s = run(started, report({ outcome: "pasted", text: "Hello" }), { type: "boxTimeout" });
    expect(s.phase).toBe("failed");
    expect(s.failure).toMatchObject({ check: "pasting", reason: "pasteNotSeen" });
    const passed = run(started, report({ outcome: "pasted", text: "Hello" }), { type: "boxReceived", text: "Hello" }, { type: "boxTimeout" });
    expect(passed.phase).toBe("passed");
  });

  it("copied-only waits for the user's paste and passes on boxReceived", () => {
    const s = run(started, report({ outcome: "copied", text: "Hello" }));
    expect(s.phase).not.toBe("failed");
    expect(s.checks.pasting).toBe("running");
    expect(s.awaitingBox).toBe(true);
    expect(s.hint).toBe("copiedOnly");
    expect(s.failure).toBeNull();
    expect(unresolved(s)).toBeNull();
    // The user may take longer than the box timeout
    expect(testReducer(s, { type: "boxTimeout" }).phase).not.toBe("failed");

    const passed = testReducer(s, { type: "boxReceived", text: "Hello" });
    expect(passed.phase).toBe("passed");
    expect(passed.checks.pasting).toBe("ok");
    expect(passed.hint).toBeNull();
  });

  it('micError "permission" maps to micBlocked', () => {
    const blocked = run(started, { type: "micError", message: "Microphone permission denied" });
    expect(blocked.phase).toBe("failed");
    expect(blocked.checks.microphone).toBe("failed");
    expect(blocked.failure).toMatchObject({ check: "microphone", reason: "micBlocked" });

    const missing = run(started, { type: "micError", message: "No microphone found" });
    expect(missing.failure).toMatchObject({ check: "microphone", reason: "micMissing" });
  });

  it("micError with no started still means the hotkey worked", () => {
    const s = run({ type: "micError", message: "Microphone is busy or unavailable" });
    expect(s.checks.hotkey).toBe("ok");
    expect(s.failure).toMatchObject({ check: "microphone", reason: "micBusy" });
  });

  it("maps each microphone error to its reason", () => {
    const reason = (message: string) => run(started, { type: "micError", message }).failure?.reason;
    // Only a denied permission is the OS privacy setting
    expect(reason("Microphone permission denied")).toBe("micBlocked");
    expect(reason("Microphone is busy or unavailable (Access is denied. (0x80070005))")).toBe("micBlocked");
    expect(reason("NotAllowedError: Permission denied")).toBe("micBlocked");
    // Busy, or not answering: another app, or asleep
    expect(reason("Microphone didn't respond")).toBe("micBusy");
    expect(reason("Microphone is busy or unavailable (The device is in use)")).toBe("micBusy");
    expect(reason("NotReadableError")).toBe("micBusy");
    // Missing
    expect(reason("No microphone found")).toBe("micMissing");
    expect(reason("Selected microphone not found")).toBe("micMissing");
    // Anything else about the device: Voki can't use it
    expect(reason("Unsupported microphone sample format U64")).toBe("micUnusable");
    expect(reason("Unsupported microphone sample...")).toBe("micUnusable");
  });

  it("transcribeTimeout fails speech to text while it is still being worked on", () => {
    const s = run(started, { type: "stopped" }, { type: "transcribeTimeout" });
    expect(s.phase).toBe("failed");
    expect(s.failure).toEqual({
      check: "transcription",
      reason: "transcribeError",
      detail: "Speech to text is taking too long",
    });
    expect(s.checks.transcription).toBe("failed");
    // Not proven either way: no spinner left on the microphone
    expect(s.checks.microphone).toBe("pending");

    // Also without the stop (recording-stop missed)
    expect(run(started, { type: "transcribeTimeout" }).failure?.reason).toBe("transcribeError");

    // A late transcript still counts
    const late = testReducer(s, report({ outcome: "pasted", text: "Hello" }));
    expect(late.checks.transcription).toBe("ok");
    expect(late.awaitingBox).toBe(true);
  });

  it("transcribeTimeout does nothing once speech to text is done or before a start", () => {
    const delivered = run(started, { type: "stopped" }, report({ outcome: "pasted", text: "Hello" }));
    expect(testReducer(delivered, { type: "transcribeTimeout" })).toBe(delivered);
    expect(run({ type: "transcribeTimeout" })).toEqual(initialTestState);
    const failed = run(started, { type: "stopped" }, report({ result: "empty" }));
    expect(testReducer(failed, { type: "transcribeTimeout" })).toBe(failed);
  });

  it("idleTimeout only fails the hotkey while waiting", () => {
    const idle = run({ type: "idleTimeout" });
    expect(idle.phase).toBe("failed");
    expect(idle.checks.hotkey).toBe("failed");
    expect(idle.failure).toMatchObject({ check: "hotkey", reason: "hotkeyIdle" });

    const listening = run(started, { type: "idleTimeout" });
    expect(listening.phase).toBe("listening");
    expect(listening.failure).toBeNull();
  });

  it("a cancelled dictation goes back to waiting and keeps the hotkey", () => {
    const s = run(started, report({ result: "cancelled" }));
    expect(s.phase).toBe("waiting");
    expect(s.checks).toEqual({ hotkey: "ok", microphone: "pending", transcription: "pending", pasting: "pending" });
    expect(s.failure).toBeNull();
    // The hotkey already worked, so waiting longer isn't a hotkey problem
    expect(testReducer(s, { type: "idleTimeout" }).phase).toBe("waiting");
  });

  it("maps each error to the part that failed", () => {
    const access = run(started, report({ result: "error", error: "Accessibility permission is needed to paste" }));
    expect(access.failure).toMatchObject({ check: "pasting", reason: "accessibility" });
    expect(access.checks).toMatchObject({ microphone: "ok", transcription: "ok", pasting: "failed" });

    const mic = run(started, report({ result: "error", error: "No microphone found" }));
    expect(mic.failure).toMatchObject({ check: "microphone", reason: "micMissing", detail: "No microphone found" });

    const busy = run(started, report({ result: "error", error: "Microphone is busy" }));
    expect(busy.failure).toMatchObject({ check: "microphone", reason: "micBusy" });

    const unusable = run(started, report({ result: "error", error: "Unsupported microphone sample..." }));
    expect(unusable.failure).toMatchObject({ check: "microphone", reason: "micUnusable" });

    const timeout = run(started, report({ result: "error", error: "Speech to text didn't finish in time" }));
    expect(timeout.failure).toMatchObject({ check: "transcription", reason: "transcribeError" });

    const stt = run(started, report({ result: "error", error: "Whisper model not downloaded" }));
    expect(stt.failure).toMatchObject({ check: "transcription", reason: "transcribeError", detail: "Whisper model not downloaded" });
    expect(stt.checks.microphone).toBe("ok");

    const copy = run(started, report({ result: "error", error: "Couldn't copy the text" }));
    expect(copy.failure).toMatchObject({ check: "pasting", reason: "pasteUnavailable" });
    expect(copy.checks).toMatchObject({ microphone: "ok", transcription: "ok", pasting: "failed" });
  });

  it("ignores reports until a dictation has started", () => {
    expect(run(report({ result: "empty" }))).toEqual(initialTestState);
    expect(run(report({ result: "error", error: "No microphone found" }))).toEqual(initialTestState);
    expect(run(report({ outcome: "pasted", text: "Hello" }))).toEqual(initialTestState);
    // After Try again too: the old dictation's report doesn't count
    const retried = run(started, report({ result: "empty" }), { type: "reset" });
    expect(testReducer(retried, report({ result: "empty" }))).toBe(retried);
    // A microphone error is still taken (no recording-start comes for it)
    expect(run({ type: "micError", message: "No microphone found" }).failure?.reason).toBe("micMissing");
  });

  it("any report but a cancel means the hotkey worked", () => {
    const listening = run(started);
    expect(testReducer(listening, report({ result: "empty" })).checks.hotkey).toBe("ok");
  });

  it("ignores reports after a pass, from other dictations, and from transforms", () => {
    const passed = run(started, report({ outcome: "pasted", text: "Hello" }), { type: "boxReceived", text: "Hello" });
    expect(testReducer(passed, report({ result: "empty" }))).toBe(passed);

    const listening = run(started);
    expect(testReducer(listening, report({ generation: 2, result: "empty" }))).toBe(listening);
    expect(testReducer(listening, report({ kind: "transform", result: "empty" }))).toBe(listening);
    expect(testReducer(listening, report({ kind: "dictation", result: "empty" })).phase).toBe("failed");
  });

  it("reset returns to waiting and keeps only a proven hotkey", () => {
    const s = run(started, report({ outcome: "pasteNotSeen", text: "Hello" }), { type: "reset" });
    expect(s.phase).toBe("waiting");
    expect(s.checks).toEqual({ hotkey: "ok", microphone: "pending", transcription: "pending", pasting: "pending" });
    expect(s.failure).toBeNull();
    expect(s.text).toBe("");
    expect(s.generation).toBeNull();
    // The hotkey already worked, so waiting after Try again isn't a hotkey problem
    expect(testReducer(s, { type: "idleTimeout" }).phase).toBe("waiting");

    const mac = runFrom(createTestState({ mac: true }), started, { type: "reset" });
    expect(mac.mac).toBe(true);
    expect(mac.checks.hotkey).toBe("ok");
  });

  it("reset after a hotkey failure or before any attempt keeps nothing", () => {
    expect(run({ type: "idleTimeout" }, { type: "reset" })).toEqual(initialTestState);
    expect(run({ type: "reset" })).toEqual(initialTestState);
  });

  it("ignores a new start after a pass (Try again re-runs it)", () => {
    const passed = run(started, report({ outcome: "pasted", text: "Hello" }), { type: "boxReceived", text: "Hello" });
    expect(testReducer(passed, { type: "started", generation: 2 })).toBe(passed);
    expect(runFrom(passed, { type: "reset" }, { type: "started", generation: 2 }).phase).toBe("listening");
  });

  it("unresolved names the first failed check", () => {
    expect(unresolved(initialTestState)).toBeNull();
    expect(unresolved(run({ type: "idleTimeout" }))).toBe("hotkey");
    expect(unresolved(run(started, report({ result: "empty" })))).toBe("microphone");
    expect(unresolved(run(started, report({ outcome: "pasteNotSeen", text: "x" })))).toBe("pasting");
  });
});
