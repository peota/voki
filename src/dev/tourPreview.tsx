// Dev-only: renders the feature tour alone, for screenshots. /preview.html?tour=1
// card=1..N opens that card of the tour as it stands (without AI the transform card isn't in it).
// localai=ollama|lmstudio|both|empty|none: what the local AI check finds (empty = Ollama running with no models).
// ai=ready: AI set up (Ollama). aimode=light|rewrite: the cleanup mode. trytext=<sentence>: what Try it heard
// (the cleanup card's "Clean up my sentence"). theme=<color> (read in preview.tsx).
// live=1 plays the card's try through mocked events: a word added and a sentence dictated into the
// practice box (words), "Clean up my sentence" pressed (cleanup, with ai=ready&trytext=…), the spoken
// symbols dictated (developer), a transform (transform; set tkeys too). live=fail: a failed transform.
// mac=1 (read in preview.tsx): look like a Mac.
// pick=<segment label> clicks it. devmode=editors|everywhere, tkeys=<keys> (transform hotkey), vocab=a,b (dictionary). Mock IPC comes from preview.tsx.
import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import { Tour } from "../components/tour/Tour";
import { TRANSFORM_SAMPLE } from "../components/tour/cards/TransformCard";
import { tourFeatures } from "../lib/features";
import { rememberTryText } from "../lib/tour";
import type { AppSettings } from "../stores/appStore";
import "../styles/globals.css";

const params = new URLSearchParams(location.search);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What the user types or Voki pastes, through the same events a real one fires. */
function typeInto(el: HTMLInputElement | HTMLTextAreaElement, text: string, inputType = "insertText") {
  el.focus();
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, text);
  el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));
}

let generation = 10;
/** One dictation into the focused window, the way Rust and the overlay report it, pasted into the box it focused. */
async function dictate(text: string) {
  const g = ++generation;
  await emit("recording-start", { generation: g, kind: "dictate" });
  await wait(250);
  await emit("recording-stop");
  await wait(250);
  const box = document.activeElement;
  if (box instanceof HTMLTextAreaElement) typeInto(box, text, "insertFromPaste");
  await emit("dictation-report", { generation: g, kind: "dictation", result: "delivered", outcome: "pasted", text, peak: 0.4 });
}

async function playLive(card: string) {
  await wait(600);
  switch (card) {
    case "words": {
      const input = document.querySelector<HTMLInputElement>("form input");
      if (!input) return;
      typeInto(input, "Shachar");
      await wait(80);
      document.querySelector<HTMLButtonElement>("form button[type=submit]")?.click();
      await wait(200);
      await dictate("Can you send Shachar the notes from today?");
      break;
    }
    case "cleanup":
      [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => /my sentence/.test(b.textContent ?? ""))?.click();
      break;
    case "developer":
      await dictate("Open paren x close paren.");
      break;
    case "transform-fail":
      await emit("recording-start", { generation: 2, kind: "transform" });
      await emit("dictation-report", { generation: 2, kind: "transform", result: "error", error: "Text not changed: nothing was selected" });
      break;
    case "transform": {
      const box = [...document.querySelectorAll("textarea")].find((t) => t.value === TRANSFORM_SAMPLE);
      if (!box) return;
      await emit("recording-start", { generation: 2, kind: "transform" });
      await emit("recording-stop");
      await wait(200);
      typeInto(box, "Hi, could you please send me the file by tomorrow?", "insertFromPaste");
      await emit("dictation-report", { generation: 2, kind: "transform", result: "delivered", outcome: "pasted", text: box.value });
      break;
    }
  }
}

export function mountTourPreview(initial: AppSettings) {
  document.documentElement.setAttribute("data-theme", initial.theme || "lunar");
  document.body.className = "settings-window";
  if (params.get("trytext")) rememberTryText(params.get("trytext"));

  const ctx = { mac: /Mac/i.test(navigator.userAgent), version: "1.1.0" };
  const aiMode = params.get("aimode") as AppSettings["aiMode"] | null;
  const first: AppSettings = {
    ...initial,
    aiMode: aiMode ?? (params.get("ai") === "ready" ? "light" : "literal"),
    aiProvider:
      params.get("ai") === "ready" ? { preset: "ollama", baseUrl: "http://localhost:11434/v1", model: "llama3.2", apiKey: "" } : initial.aiProvider,
    developerMode: (params.get("devmode") as AppSettings["developerMode"]) || "off",
    transformHotkey: params.get("tkeys") ?? "",
    vocabulary: params.get("vocab") && params.get("vocab") !== "1" ? params.get("vocab")!.split(",") : initial.vocabulary,
  };
  const startList = tourFeatures(ctx, first);
  const start = startList[Math.min(startList.length, Math.max(1, Number(params.get("card")) || 1)) - 1];

  function Harness() {
    const [settings, setSettings] = useState<AppSettings>(first);
    const [left, setLeft] = useState<string | null>(null);
    return (
      <div className="h-screen flex flex-col bg-dark-base text-white">
        {/* The window's title bar (Settings.tsx TitleBar), so the layout matches the app */}
        <div aria-hidden className="h-8 shrink-0" />
        <Tour
          features={tourFeatures(ctx, settings)}
          start={start?.id}
          settings={settings}
          onUpdate={(k, v) => setSettings((s) => ({ ...s, [k]: v }))}
          onFinish={() => setLeft("onFinish()")}
          onOpenTab={(tab) => setLeft(`onOpenTab(${tab})`)}
          onBack={() => setLeft("onBack()")}
        />
        {left && <p className="fixed bottom-20 right-2 text-xs text-zinc-400">{left}</p>}
      </div>
    );
  }

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <Harness />
    </React.StrictMode>,
  );

  if (params.get("live") === "1" && start) void playLive(start.id);
  // pick=<label>: clicks that segment, like a user (pick=Light on the cleanup card without AI)
  const pick = params.get("pick");
  if (pick)
    setTimeout(() => {
      [...document.querySelectorAll<HTMLButtonElement>("[role=radio]")].find((b) => b.textContent?.trim().startsWith(pick))?.click();
    }, 700);
  if (params.get("live") === "fail" && start?.id === "transform") void playLive("transform-fail");
}
