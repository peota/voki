// Dev-only browser preview of the Settings window (served by Vite at /preview.html,
// not part of the production build). Mocks Tauri IPC so the UI renders without the
// Rust backend, for screenshots and design iteration.
//
// Query params: mics=1 (fake microphones), tab=recording|speech|dictionary|history|ai|appearance|general|about, ai=literal|light|rewrite, preset=openai|ollama|custom, model2=<local model>, theme=<color>, fx=equalizer|livewire|awakened, timer=1,
// engine=local|cloud, mode=hold|toggle, focus=1, model=0 (no model downloaded), translate=1, key=1, style=<style>, onboarding=1 (show first-run flow), update=1 (update available), syslangs=en,he (languages on this computer), updated=1 (just updated), checked=ok|fail, autocheck=0, blocked=1,
// test=waiting|listening|transcribing|passed|copied|silent|blocked|hotkey|paste|access|error|error1 (Try it alone, see testPreview.tsx)
// tour=1&card=1..4&localai=ollama|lmstudio|both|empty|none&ai=ready&trytext=<sentence>&live=1|fail&mac=1&theme=<color> (the feature tour alone, see tourPreview.tsx)
// onboarding=1&otest=passed|paste|silent|none: the whole first run; Try it plays that script (default passed) a moment after it opens
// check=ok|fail (the last test dictation, About → Help), view=tour|test (opens it from About → Help), tourseen=1

import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { defaultSettings, type AppSettings } from "../stores/appStore";
import { version as VERSION } from "../../package.json";

const params = new URLSearchParams(location.search);
// Screens that show Try it: alone, in the first run, or opened from About
// mics=1: the same fake microphones elsewhere (README screenshots of the Recording tab)
const showsTry = params.has("test") || params.get("onboarding") === "1" || params.get("view") === "test" || params.get("mics") === "1";

// test=access is the macOS case: look like a Mac before any component reads the user agent
if (params.get("test") === "access" || params.get("mac") === "1") {
  Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" });
}
// Try it lists microphones; headless Chrome never answers getUserMedia, so answer for it
if (showsTry && navigator.mediaDevices) {
  navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error("preview"));
  navigator.mediaDevices.enumerateDevices = () => Promise.resolve([]);
}
// A headless or background preview tab isn't focused, and Try it and the Esc card ignore dictations while it isn't
if (showsTry || params.has("tour") || params.get("view") === "tour") document.hasFocus = () => true;

const settings: AppSettings = {
  ...defaultSettings,
  onboardingCompleted: params.get("onboarding") !== "1",
  theme: (params.get("theme") as AppSettings["theme"]) || "lunar",
  overlayTheme: (params.get("fx") as AppSettings["overlayTheme"]) || "equalizer",
  showRecordingTime: params.get("timer") === "1",
  sttEngine: (params.get("engine") as AppSettings["sttEngine"]) || "local",
  whisperModel: "small",
  hotkeyMode: (params.get("mode") as AppSettings["hotkeyMode"]) || "hold",
  focusMode: params.get("focus") === "1",
  translationEnabled: params.get("translate") === "1",
  // ai=ready is the tour preview's "AI set up", not a mode
  aiMode: (["literal", "light", "rewrite"].includes(params.get("ai") ?? "") ? params.get("ai") : "literal") as AppSettings["aiMode"],
  aiProvider: {
    ...{
      openai: { preset: "openai" as const, baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
      ollama: { preset: "ollama" as const, baseUrl: "http://localhost:11434/v1", model: params.get("model2") ?? "" },
      custom: { preset: "custom" as const, baseUrl: "", model: "" },
    }[(params.get("preset") as "openai" | "ollama" | "custom") || "openai"],
    apiKey: params.get("key") === "1" ? "sk-preview-key" : "",
  },
  writingStyle: params.get("style") || "none",
  languages: (params.get("langs") || "en").split(","),
  language: (params.get("langs") || "en").split(",")[0],
  languageMode: (params.get("lmode") as AppSettings["languageMode"]) || "fixed",
  recentApps: params.get("apps") === "1" ? [{ id: "slack.exe", name: "slack" }, { id: "olk.exe", name: "Outlook" }, { id: "code.exe", name: "VS Code" }] : [],
  appRules: params.get("apps") === "1" ? [{ app: "code.exe", name: "VS Code", developer: true, aiMode: "literal" }] : [],
  vocabulary: params.get("vocab") === "1" ? ["Voki", "Deepgram", "Tauri", "ivrit.ai"] : [],
  replacements: params.get("vocab") === "1" ? [{ from: "btw", to: "by the way" }, { from: "אממ", to: "" }] : [],
  tourSeen: params.get("tourseen") === "1",
  dictationCheck:
    params.get("check") === "ok"
      ? { at: Date.now() - 2 * 3_600_000, failed: null }
      : params.get("check") === "fail"
        ? { at: Date.now() - 2 * 3_600_000, failed: "pasting" }
        : null,
};

// Without fx, leave overlayTheme unset like settings saved before it existed (exercises the migration)
if (!params.get("fx")) delete (settings as Partial<AppSettings>).overlayTheme;

const store: Record<string, unknown> = { settings };

const PREVIEW_NOTES = [
  "## What's new",
  "- **Faster** GPU transcription on Windows (Vulkan) and macOS (Metal)",
  "- New Hebrew Turbo model by ivrit.ai",
  "- Download progress for models",
  "- Redesigned settings",
].join("\n");

const models = [
  { id: "base", name: "Base", size_label: "~142 MB", downloaded: true, note: null },
  { id: "small", name: "Small", size_label: "~466 MB", downloaded: true, note: null },
  { id: "medium", name: "Medium", size_label: "~1.5 GB", downloaded: false, note: null },
  { id: "ivrit-turbo", name: "Hebrew Turbo", size_label: "~1.6 GB", downloaded: false, note: "Best for Hebrew · ivrit.ai" },
];

const now = Date.now();
const PREVIEW_HISTORY = [
  { id: "t", createdAt: now - 30_000, text: "Hi team, the meeting has moved to Monday at 10.", raw: "make it more formal", original: "hey guys meeting is monday 10 now", enhanced: null, kind: "transform", app: "Slack", engine: "local", model: "small", language: "en", translated: false, durationMs: 1800, hasAudio: false },
  { id: "a", createdAt: now - 60_000, text: "So I think we should ship it on Monday, after the review.", raw: "so um I think we should uh ship it on monday after the the review", original: "so um I think we should uh ship it on monday after the the review", enhanced: "light", app: "Outlook", engine: "local", model: "small", language: "en", translated: false, durationMs: 5200, hasAudio: true },
  { id: "b", createdAt: now - 3_600_000, text: "תעשה push ל-branch של ה-feature ואז תפתח PR (בערך 3.5 שעות).", raw: "אממ תעשה push ל branch של ה feature ואז תפתח PR בערך שלוש וחצי שעות", original: "תעשה push ל branch של ה feature ואז תפתח PR בערך שלוש וחצי שעות", enhanced: "light", engine: "local", model: "ivrit-turbo", language: "he", translated: false, durationMs: 7400, hasAudio: true },
  { id: "c", createdAt: now - 86_400_000, text: "Bonjour à tous, la réunion est reportée à demain.", raw: "hello everyone the meeting is moved to tomorrow", original: "hello everyone the meeting is moved to tomorrow", enhanced: null, engine: "cloud", model: null, language: "en", translated: true, targetLanguage: "fr", durationMs: 3100, hasAudio: false },
];

// checked=ok|fail: the last update check; autocheck=0: automatic checks off; blocked=1: below minVersion
if (params.get("checked")) (store as Record<string, unknown>).lastUpdateCheck = { at: Date.now() - 2 * 3_600_000, ok: params.get("checked") === "ok" };
if (params.get("autocheck") === "0") (settings as Partial<AppSettings>).autoCheckUpdates = false;
// updated=1: Voki just restarted into this version (the "Updated" note)
if (params.get("updated") === "1") (store as Record<string, unknown>).justUpdated = { version: VERSION, from: "1.0.0", notes: PREVIEW_NOTES };

mockWindows("main");
mockIPC(
  (cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case "plugin:app|version":
        return VERSION;
      case "plugin:store|load":
      case "plugin:store|get_store":
        return 1;
      case "plugin:store|get":
        return [store[a.key as string] ?? null, a.key as string in store];
      case "plugin:store|set":
        store[a.key as string] = a.value;
        return null;
      case "plugin:store|delete":
        delete store[a.key as string];
        return true;
      case "secrets_supported":
        return false;
      case "tray_set_update":
        return null;
      case "dictation_is_active":
        return false;
      case "check_version_gate":
        return { blocked: params.get("blocked") === "1", min_version: "1.2.0", current_version: VERSION };
      case "plugin:clipboard-manager|write_text":
        return null;
      case "plugin:updater|check": {
        // The updater plugin's metadata for a newer version, or null when current
        if (params.get("update") !== "1") return null;
        const [major, minor] = VERSION.split(".").map(Number);
        const next = `${major}.${minor + 1}.0`;
        return { rid: 1, currentVersion: VERSION, version: next, date: null, body: PREVIEW_NOTES, rawJson: {} };
      }
      case "whisper_list_models":
        // test=error1: only one model downloaded
        return params.get("test") === "error1" ? models.map((m) => ({ ...m, downloaded: m.id === "small" })) : models;
      case "list_input_devices":
        return showsTry
          ? [
              { id: "realtek", label: "Microphone Array (Realtek)", is_default: true },
              { id: "usb", label: "USB Headset", is_default: false },
            ]
          : [];
      case "whisper_languages":
        return [["en", "English"], ["he", "Hebrew"], ["ar", "Arabic"], ["es", "Spanish"], ["fr", "French"], ["de", "German"], ["ru", "Russian"]].map(([code, name]) => ({ code, name }));
      case "system_languages":
        return (params.get("syslangs") ?? "en,he").split(",").filter(Boolean);
      case "history_list":
        return params.get("history") === "1" ? PREVIEW_HISTORY : [];
      case "llm_models":
        return ["gemma3", "llama3.2", "qwen3:8b"];
      case "llm_chat": {
        // A plausible cleanup of the transcript the request carries: fillers out, a capital, a period
        const messages = ((a.request as { messages?: { role: string; content: string }[] } | undefined)?.messages ?? []);
        const said = messages[messages.length - 1]?.content.match(/<transcript>([\s\S]*?)<\/transcript>/)?.[1]?.trim();
        if (!said) return "So this is a quick test of the cleanup.";
        const clean = said.replace(/\b(um+|uh+|like,)\s*/gi, "").replace(/\b(\w+) \1\b/gi, "$1").replace(/\s+/g, " ").trim();
        return new Promise((resolve) => setTimeout(() => resolve(`${clean[0].toUpperCase()}${clean.slice(1).replace(/[.!?]*$/, ".")}`), 400));
      }
      case "whisper_is_ready":
        return params.get("model") !== "0";
      case "local_ai_servers": {
        // localai=ollama|lmstudio|both|empty|none, answered after a moment like the real 500 ms check
        const found = params.get("localai") ?? "none";
        const servers = [
          ...(found === "ollama" || found === "both" ? [{ preset: "ollama", models: ["llama3.2", "qwen3:8b"] }] : []),
          ...(found === "lmstudio" || found === "both" ? [{ preset: "lmstudio", models: ["qwen3-8b"] }] : []),
          ...(found === "empty" ? [{ preset: "ollama", models: [] }] : []),
        ];
        return new Promise((resolve) => setTimeout(() => resolve(servers), 250));
      }
      default:
        return null;
    }
  },
  { shouldMockEvents: true },
);

// Switch to the requested tab once the sidebar has rendered (view=tour|test goes through About → Help).
const view = params.get("view");
const tab = view ? "about" : params.get("tab");
if (tab) {
  const label = tab[0].toUpperCase() + tab.slice(1);
  const timer = setInterval(() => {
    const btn = [...document.querySelectorAll("aside button")].find(
      (b) => b.textContent?.trim().toLowerCase() === label.toLowerCase(),
    ) as HTMLButtonElement | undefined;
    if (btn) {
      btn.click();
      clearInterval(timer);
      if (view)
        setTimeout(() => {
          const label = view === "tour" ? "Take the tour" : "Test dictation";
          ([...document.querySelectorAll("main button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined)?.click();
        }, 100);
      // scroll=N: scroll the page N px (to see the header fade)
      const by = Number(params.get("scroll") || 0);
      if (by)
        setTimeout(() => {
          const main = document.querySelector("main");
          main?.scrollTo(0, by);
          main?.dispatchEvent(new Event("scroll"));
        }, 300);
    }
  }, 50);
}

if (params.has("test")) {
  (await import("./testPreview")).mountTestPreview(settings, params.get("test") || "waiting");
} else if (params.has("tour")) {
  (await import("./tourPreview")).mountTourPreview(settings);
} else if (params.has("overlay")) {
  (await import("./overlayPreview")).mountOverlayPreview();
} else {
  await import("../main");
  if (params.get("onboarding") === "1") (await import("./testPreview")).playWhenTryOpens(params.get("otest") || "passed");
}
