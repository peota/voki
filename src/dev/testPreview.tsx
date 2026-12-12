// Dev-only: renders Try it (TestDictation) alone and plays a scripted dictation
// through the mocked Tauri events, for screenshots. /preview.html?test=<state>
// States: waiting, listening, transcribing, passed, copied, silent, blocked, hotkey, paste, access (macOS), error, error1 (one model)
// &tmode=standalone shows the About → Help variant. Mock IPC comes from preview.tsx.
// playWhenTryOpens: the same scripts inside the real first run (?onboarding=1&otest=<state>).
import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import { TestDictation } from "../components/tour/TestDictation";
import type { DictationReport } from "../lib/diagnostics";
import type { AppSettings } from "../stores/appStore";
import "../styles/globals.css";

export const PREVIEW_MIC = { id: "realtek", label: "Microphone Array (Realtek)", webviewId: "" };
const SAID = "So I think this is going to save me a lot of typing.";

type Step = [string, unknown?];

/** The events each state needs, in order. */
function script(state: string): Step[] {
  const start: Step = ["recording-start", { generation: 1 }];
  const stop: Step = ["recording-stop"];
  const report = (r: Omit<DictationReport, "generation">): Step => ["dictation-report", { generation: 1, kind: "dictation", ...r }];
  switch (state) {
    case "listening":
      return [start];
    case "transcribing":
      return [start, stop];
    case "passed":
      return [start, stop, report({ result: "delivered", outcome: "pasted", text: SAID, peak: 0.4 }), ["paste"]];
    case "copied":
      return [start, stop, report({ result: "delivered", outcome: "copied", text: SAID, peak: 0.4 })];
    case "silent":
      return [start, stop, report({ result: "empty", peak: 0 })];
    case "blocked":
      return [["recording-error", { message: "Microphone permission denied", generation: 1, kind: "dictate" }]];
    case "paste":
      return [start, stop, report({ result: "delivered", outcome: "pasteNotSeen", text: SAID, peak: 0.4 })];
    case "access":
      return [start, stop, report({ result: "delivered", outcome: "pasteUnavailable", text: SAID, peak: 0.4 })];
    case "error":
    case "error1":
      return [start, stop, report({ result: "error", error: "The Small model couldn't be loaded", peak: 0.4 })];
    default:
      return [];
  }
}

/** What Voki's Ctrl+V does to the focused box. */
function pasteIntoBox(text: string) {
  const box = document.getElementById("try-box") as HTMLTextAreaElement | null;
  if (!box) return;
  box.focus();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  setter.call(box, text);
  box.dispatchEvent(new Event("input", { bubbles: true }));
}

async function play(state: string) {
  for (const [event, payload] of script(state)) {
    if (event === "paste") pasteIntoBox(SAID);
    else await emit(event, payload);
    await new Promise((r) => setTimeout(r, 60));
  }
}

/** Plays `state` each time the Try it box appears (onboarding: also after Back and Next again). */
export function playWhenTryOpens(state: string) {
  let shown = false;
  setInterval(() => {
    const now = document.getElementById("try-box") !== null;
    if (now && !shown) setTimeout(() => void play(state), 600);
    shown = now;
  }, 150);
}

export function mountTestPreview(initial: AppSettings, state: string) {
  document.documentElement.setAttribute("data-theme", initial.theme || "lunar");
  document.body.className = "settings-window";

  function Harness() {
    const [settings, setSettings] = useState<AppSettings>({
      ...initial,
      autoPaste: state !== "copied",
      microphone: state === "silent" ? PREVIEW_MIC : initial.microphone,
    });
    const [left, setLeft] = useState<string | null>(null);
    return (
      <div className="h-screen flex flex-col bg-dark-base text-white">
        {/* The window's title bar (Settings.tsx TitleBar), so the layout matches the app */}
        <div aria-hidden className="h-8 shrink-0" />
        <TestDictation
          settings={settings}
          onUpdate={(k, v) => setSettings((s) => ({ ...s, [k]: v }))}
          mode={new URLSearchParams(location.search).get("tmode") === "standalone" ? "standalone" : "onboarding"}
          onDone={(failed) => setLeft(`onDone(${failed ?? "null"})`)}
          onSkip={() => setLeft("onSkip()")}
          onBack={() => setLeft("onBack()")}
          onStartUsing={() => setLeft("onStartUsing()")}
          idleMs={state === "hotkey" ? 300 : undefined}
        />
        {left && <p className="fixed top-2 right-2 text-xs text-zinc-500">{left}</p>}
      </div>
    );
  }

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <Harness />
    </React.StrictMode>,
  );

  // Let the listeners register, then play the script
  setTimeout(() => void play(state), 400);
}
