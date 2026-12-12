import { useEffect, useCallback } from "react";
import { load } from "@tauri-apps/plugin-store";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { enable as enableAutostart, disable as disableAutostart } from "@tauri-apps/plugin-autostart";
import { useAppStore, defaultSettings, THEMES, OVERLAY_THEMES, type AppSettings, type OverlayTheme, type Theme } from "../stores/appStore";
import { log } from "../lib/logger";
import { upgradeLegacyChoice, type NativeInputDevice } from "../lib/mic";
import { hotkeysEqual } from "../lib/history";
import { moveSecretsFromFile, readSecrets, secretsSupported, withSecrets, withoutSecrets, writeSecret } from "../lib/secrets";
import { migrateLanguageSettings, normalizeLanguages } from "../lib/languages";
import { migrateAiProvider } from "../lib/enhance";
import { migrateDeveloperMode } from "../lib/profiles";
import { serialize } from "../lib/serialize";

const STORE_FILE = "settings.json";

/** Colors from before the two-tone palettes, and the palette each one moves to. */
const RETIRED_COLORS: Record<string, Theme> = {
  amethyst: "vaporwave",
  rosewood: "ember",
  blossom: "sakura",
  midnight: "lunar",
  glacier: "lunar",
  neonfield: "jade",
};

let storeInstance: Awaited<ReturnType<typeof load>> | null = null;

/**
 * Every read-merge-write of "settings" in this window goes through this queue,
 * so each one reads the file after the previous write finished (two changes in
 * the same tick would otherwise both start from the same snapshot, and one would be lost).
 * Never queue a job from inside another job: it would wait for itself.
 */
const settingsWrite = serialize();

/** Settings the Rust recorder reads: it starts local recordings from the hotkey itself. */
const RECORDER_KEYS: (keyof AppSettings)[] = ["sttEngine", "microphone", "enablePreBuffer", "whisperModel", "livePreview"];

/** Settings Rust decides each dictation's language and model from. */
const LANGUAGE_KEYS: (keyof AppSettings)[] = ["languages", "languageMode", "modelByLanguage", "whisperModel"];

/** Push the language settings to Rust. */
export function syncLanguage(s: AppSettings): Promise<void> {
  return invoke("language_configure", {
    settings: {
      languages: s.languages,
      languageMode: s.languageMode,
      modelByLanguage: s.modelByLanguage ?? {},
      whisperModel: s.whisperModel || "small",
    },
  });
}

/** Push the recorder's settings to Rust. */
export function syncRecorder(s: AppSettings): Promise<void> {
  return invoke("recorder_configure", {
    settings: {
      engineLocal: s.sttEngine === "local",
      deviceId: s.microphone.id,
      deviceLabel: s.microphone.label,
      preroll: s.enablePreBuffer,
      model: s.whisperModel || "small",
      livePreview: s.livePreview ?? false,
    },
  });
}

async function getStore() {
  if (!storeInstance) {
    storeInstance = await load(STORE_FILE, {
      defaults: {},
      autoSave: true,
    });
  }
  return storeInstance;
}

/** Read settings directly from the persisted Tauri store (cross-window safe). */
export async function loadSettingsFromDisk(): Promise<AppSettings | null> {
  try {
    const store = await getStore();
    const saved = await store.get<Partial<AppSettings>>("settings");
    if (!saved) return null;
    const merged = { ...defaultSettings, ...saved };
    // Live Wire and Awakened were briefly stored as the color theme; they're overlay themes now
    const legacy = merged.theme as string;
    if (legacy === "livewire" || legacy === "awakened") {
      if (!saved.overlayTheme) merged.overlayTheme = legacy as OverlayTheme;
      merged.theme = "lunar";
    }
    // The first six colors were replaced by two-tone palettes: move to the nearest one
    if (Object.prototype.hasOwnProperty.call(RETIRED_COLORS, legacy)) merged.theme = RETIRED_COLORS[legacy];
    // Anything that no longer exists falls back to the default
    if (!THEMES.includes(merged.theme)) merged.theme = defaultSettings.theme;
    if (!OVERLAY_THEMES.includes(merged.overlayTheme)) merged.overlayTheme = defaultSettings.overlayTheme;
    // One `language` became a list of languages and a mode (Phase 3)
    Object.assign(merged, migrateLanguageSettings(saved));
    // The OpenAI key for translation became an AI provider (Phase 4)
    merged.aiProvider = migrateAiProvider(saved);
    // Developer mode was an on/off switch before the three-way choice
    merged.developerMode = migrateDeveloperMode(saved.developerMode);
    if (!["literal", "light", "rewrite"].includes(merged.aiMode)) merged.aiMode = "literal";
    // Before native device ids the microphone was only a WebView deviceId
    const legacyDevice = (saved as { audioDevice?: unknown }).audioDevice;
    if (!saved.microphone && typeof legacyDevice === "string" && legacyDevice) {
      merged.microphone = { id: "", label: "", webviewId: legacyDevice };
    }
    // API keys live in the credential store where there is one (Windows)
    if (await secretsSupported()) {
      // Keys still in settings.json move there, and are blanked in the file once moved
      const moved = await moveSecretsFromFile(merged);
      if (moved.length) {
        await settingsWrite(async () => {
          // Re-read: another change may have been saved since `saved` was read
          const latest = (await store.get<Partial<AppSettings>>("settings")) ?? saved;
          const clean: Record<string, unknown> = { ...latest };
          // Only blank a key that is still the one moved; a newer one stays in the file
          if (moved.includes("deepgram") && latest.deepgramApiKey === merged.deepgramApiKey) clean.deepgramApiKey = "";
          if (moved.includes("ai") && migrateAiProvider(latest).apiKey === merged.aiProvider.apiKey) {
            clean.aiProvider = { ...migrateAiProvider(latest), apiKey: "" };
            delete clean.openaiApiKey;
          }
          await store.set("settings", clean);
        });
      }
      const stored = await readSecrets();
      if (stored) return withSecrets(merged, stored);
    }
    return merged;
  } catch {
    return null;
  }
}

/** Load saved overlay position from the persisted store. */
export async function loadOverlayPosition(): Promise<{ x: number; y: number } | null> {
  try {
    const store = await getStore();
    return (await store.get<{ x: number; y: number }>("overlayPosition")) ?? null;
  } catch {
    return null;
  }
}

/** Save overlay position to the persisted store. */
export async function saveOverlayPosition(x: number, y: number): Promise<void> {
  try {
    const store = await getStore();
    await store.set("overlayPosition", { x, y });
  } catch { /* ignore */ }
}

/** Reset overlay position so the next show will center the overlay. */
export async function resetOverlayPosition(): Promise<void> {
  try {
    const store = await getStore();
    await store.delete("overlayPosition");
  } catch { /* ignore */ }
}

/** How many apps Settings → Apps offers to pick from. */
const RECENT_APPS = 12;

/** Note an app the user dictated into (newest first), for Settings → Apps. Writes only when the list changes. */
export async function rememberApp(app: { id: string; name: string }): Promise<void> {
  try {
    const store = await getStore();
    await settingsWrite(async () => {
      const current = (await store.get<AppSettings>("settings")) || ({} as AppSettings);
      const recent = current.recentApps ?? [];
      if (recent[0]?.id === app.id) return;
      const next = [{ id: app.id, name: app.name }, ...recent.filter((a) => a.id !== app.id)].slice(0, RECENT_APPS);
      await store.set("settings", { ...current, recentApps: next });
    });
  } catch { /* ignore */ }
}

/** Toggle autoPaste on disk and return the new value. */
export async function toggleAutoPaste(): Promise<boolean> {
  const store = await getStore();
  return settingsWrite(async () => {
    const current = (await store.get<AppSettings>("settings")) || ({} as AppSettings);
    const newValue = !current.autoPaste;
    await store.set("settings", { ...current, autoPaste: newValue });
    return newValue;
  });
}

export function useSettings() {
  const { settings, settingsLoaded, setSettings, setSettingsLoaded } =
    useAppStore();

  // Load settings from Tauri store on mount
  useEffect(() => {
    if (settingsLoaded) return;

    (async () => {
      try {
        const saved = await loadSettingsFromDisk();
        if (saved) {
          setSettings(saved);
          // Apply theme to DOM
          document.documentElement.setAttribute("data-theme", saved.theme || defaultSettings.theme);
          // Sync hotkey + mode to Rust (startup only registers the default)
          // Paste-last after the dictation hotkey: Rust registered it at startup
          // against the default hotkey, which may have rejected or dropped it
          (saved.hotkey ? invoke("update_hotkey", { hotkey: saved.hotkey }) : Promise.resolve())
            .catch(() => {})
            .then(() => invoke("update_paste_last_hotkey", { hotkey: saved.pasteLastHotkey ?? "" }))
            .catch((e) => log.warn("Settings", "Paste-last hotkey not registered:", e))
            .then(() => invoke("update_paste_original_hotkey", { hotkey: saved.pasteOriginalHotkey ?? "" }))
            .catch((e) => log.warn("Settings", "Paste-original hotkey not registered:", e))
            .then(() => invoke("update_transform_hotkey", { hotkey: saved.transformHotkey ?? "" }))
            .catch((e) => log.warn("Settings", "Transform hotkey not registered:", e));
          if (saved.hotkeyMode) {
            invoke("update_hotkey_mode", { mode: saved.hotkeyMode }).catch(() => {});
          }
          // One-time: give a pre-native-id microphone choice its name and native id
          upgradeLegacyChoice(saved.microphone, () => invoke<NativeInputDevice[]>("list_input_devices"))
            .then(async (microphone) => {
              if (!microphone) return;
              const store = await getStore();
              await settingsWrite(async () => {
                const current = (await store.get<AppSettings>("settings")) || saved;
                await store.set("settings", { ...current, microphone });
              });
              setSettings({ microphone });
              syncRecorder({ ...saved, microphone }).catch(() => {});
              log.info("Settings", `Microphone choice upgraded: "${microphone.label}" (native id ${microphone.id ? "found" : "ambiguous or missing"})`);
            })
            .catch((e) => log.warn("Settings", "Microphone choice upgrade failed:", e));
        }
        setSettingsLoaded(true);
      } catch (e) {
        log.error("Settings", "Failed to load settings:", e);
        setSettingsLoaded(true);
      }
    })();
  }, [settingsLoaded, setSettings, setSettingsLoaded]);

  // Sync autoPaste when toggled via Alt+Shift+V shortcut (emitted by overlay after disk write)
  useEffect(() => {
    const unlisten = listen<{ value: boolean }>("auto-paste-changed", (event) => {
      setSettings({ autoPaste: event.payload.value });
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [setSettings]);

  // Save a setting and apply side effects
  const updateSetting = useCallback(
    async <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
      const newSettings: Partial<AppSettings> = { [key]: value };
      // The main language and `language` move together
      if (key === "languages") {
        const languages = normalizeLanguages(value);
        newSettings.languages = languages;
        newSettings.language = languages[0];
      } else if (key === "language") {
        // One language (onboarding): replace it. Several: make this one the main language
        const current = useAppStore.getState().settings.languages ?? [];
        newSettings.languages =
          current.length > 1 ? normalizeLanguages([value, ...current.filter((l) => l !== value)]) : normalizeLanguages([value]);
      }
      setSettings(newSettings);

      try {
        const store = await getStore();
        const secure = await secretsSupported();
        // Read, merge and write as one queued step, so a change made in the same tick isn't lost
        const current = await settingsWrite(async () => {
          const onDisk = await store.get<AppSettings>("settings");
          // Without a file yet, the in-memory keys came from the credential store: don't write them
          const current = onDisk || (secure ? withoutSecrets(settings) : settings);
          const toSave: Record<string, unknown> = { ...current, ...newSettings };
          // A key goes to the credential store; if the store refuses, it stays in the file
          if (secure && key === "deepgramApiKey" && (await writeSecret("deepgram", value as string))) {
            toSave.deepgramApiKey = "";
          }
          if (secure && key === "aiProvider" && (await writeSecret("ai", (value as AppSettings["aiProvider"]).apiKey ?? ""))) {
            toSave.aiProvider = { ...(value as AppSettings["aiProvider"]), apiKey: "" };
          }
          // The pre-Phase 4 OpenAI key lives on in aiProvider: don't keep a second copy
          if (key === "aiProvider") delete toSave.openaiApiKey;
          await store.set("settings", toSave);
          return current;
        });

        if (RECORDER_KEYS.includes(key)) {
          await syncRecorder({ ...defaultSettings, ...current, ...newSettings } as AppSettings);
        }
        if (LANGUAGE_KEYS.includes(key) || key === "language") {
          await syncLanguage({ ...defaultSettings, ...current, ...newSettings } as AppSettings);
        }

        if (key === "hotkey") {
          await invoke("update_hotkey", { hotkey: value as string });
          // The new dictation hotkey takes over a paste-last/original hotkey that was the same keys (Rust drops it)
          for (const k of ["pasteLastHotkey", "pasteOriginalHotkey", "transformHotkey"] as const) {
            if (current[k] && hotkeysEqual(current[k], value as string)) {
              await settingsWrite(async () => {
                const latest = (await store.get<AppSettings>("settings")) || current;
                await store.set("settings", { ...latest, [k]: "" });
              });
              setSettings({ [k]: "" });
            }
          }
        } else if (key === "hotkeyMode") {
          await invoke("update_hotkey_mode", { mode: value as string });
        } else if (key === "theme") {
          document.documentElement.setAttribute("data-theme", value as string);
        } else if (key === "autoStart") {
          await (value ? enableAutostart() : disableAutostart());
        } else if (key === "keepModelLoaded") {
          await invoke("whisper_set_keep_loaded", { keep: value as boolean });
        } else if (key === "pasteLastHotkey") {
          await invoke("update_paste_last_hotkey", { hotkey: value as string });
        } else if (key === "pasteOriginalHotkey") {
          await invoke("update_paste_original_hotkey", { hotkey: value as string });
        } else if (key === "transformHotkey") {
          await invoke("update_transform_hotkey", { hotkey: value as string });
        } else if (key === "historyRetention") {
          await invoke("history_set_retention", { retention: value as string });
        }

        // Local Whisper: get the selected model into memory now so the next
        // dictation is fast; free it when switching to the cloud engine.
        if (key === "sttEngine" && value === "cloud") {
          invoke("whisper_unload").catch(() => {});
        } else if (key === "sttEngine" || key === "whisperModel") {
          const merged = { ...current, ...newSettings } as AppSettings;
          if (merged.sttEngine === "local") {
            invoke("whisper_warm_up", { model: merged.whisperModel || "small" }).catch(() => {});
          }
        }
      } catch (e) {
        log.error("Settings", "Failed to save setting:", e);
      }
    },
    [settings, setSettings],
  );

  /**
   * Factory reset: every setting back to its default (API keys included), the
   * overlay back to the centre, and the first-run setup shown again. Downloaded
   * Whisper models are files, not settings, and are kept.
   */
  const resetAllSettings = useCallback(async () => {
    const store = await getStore();
    // Queued too, so a change still being saved can't land after the reset
    await settingsWrite(() => store.set("settings", { ...defaultSettings }));
    await store.delete("overlayPosition");
    if (await secretsSupported()) await Promise.all([writeSecret("deepgram", ""), writeSecret("ai", "")]);
    setSettings({ ...defaultSettings });
    document.documentElement.setAttribute("data-theme", defaultSettings.theme);

    // Undo side effects that live outside the settings file
    await Promise.allSettled([
      syncRecorder(defaultSettings),
      syncLanguage(defaultSettings),
      invoke("update_hotkey", { hotkey: defaultSettings.hotkey }),
      invoke("update_hotkey_mode", { mode: defaultSettings.hotkeyMode }),
      invoke("whisper_set_keep_loaded", { keep: defaultSettings.keepModelLoaded }),
      invoke("history_set_retention", { retention: defaultSettings.historyRetention }),
      invoke("update_paste_last_hotkey", { hotkey: defaultSettings.pasteLastHotkey }),
      invoke("update_paste_original_hotkey", { hotkey: defaultSettings.pasteOriginalHotkey }),
      invoke("update_transform_hotkey", { hotkey: defaultSettings.transformHotkey }),
      defaultSettings.autoStart ? enableAutostart() : disableAutostart(),
    ]);
    log.info("Settings", "All settings reset to defaults");
  }, [setSettings]);

  return { settings, settingsLoaded, updateSetting, resetAllSettings };
}
