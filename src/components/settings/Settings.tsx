import { useState, useEffect, useCallback, useRef, useLayoutEffect } from "react";
import { useSettings, loadOverlayPosition, resetOverlayPosition } from "../../hooks/useSettings";
import { useUpdater } from "../../hooks/useUpdater";
import { HotkeyPicker } from "./HotkeyPicker";
import { ApiKeyInput } from "./ApiKeyInput";
import {
  Toggle,
  OverlayThemePicker,
  ColorPicker,
  AudioDeviceSelect,
  Field,
  Segmented,
  EngineChoice,
} from "./PreferencesForm";
import { Onboarding } from "./Onboarding";
import { DictionaryTab } from "./DictionaryTab";
import { HistoryTab } from "./HistoryTab";
import { LanguageSettings, ModelPerLanguage } from "./LanguageSettings";
import { PasteHotkeys } from "./PasteHotkeys";
import { AiTab } from "./AiTab";
import { AppsTab } from "./AppsTab";
import { AboutTab, BlockedScreen, UpdatedBanner } from "./AboutTab";
import { TestDictation } from "../tour/TestDictation";
import { Tour } from "../tour/Tour";
import { tourFeatures } from "../../lib/features";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import { isEnabled as isAutostartEnabled } from "@tauri-apps/plugin-autostart";
import { listen } from "@tauri-apps/api/event";
import { downloadWhisperModel, deleteWhisperModel, listWhisperModels } from "../../lib/stt";
import type { WhisperModelInfo, WhisperDownloadProgress } from "../../lib/stt";
import { modelsForLanguages } from "../../lib/languages";
import type { AppSettings, HotkeyMode } from "../../stores/appStore";
import { IconAdjustmentsHorizontal, IconAlertTriangle, IconBook2, IconHistory, IconCheck, IconDownload, IconInfoCircle, IconSparkles, IconApps, IconMessage2, IconMicrophone, IconMinus, IconPalette, IconRotate, IconTrash, IconX } from "@tabler/icons-react";
import { LogoMark } from "../AppIcon";

type Tab = "recording" | "speech" | "dictionary" | "history" | "ai" | "apps" | "appearance" | "general" | "about";

const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  {
    id: "recording",
    label: "Recording",
    icon: <IconMicrophone className="w-[18px] h-[18px]" />,
  },
  {
    id: "speech",
    label: "Speech",
    icon: <IconMessage2 className="w-[18px] h-[18px]" />,
  },
  {
    id: "dictionary",
    label: "Dictionary",
    icon: <IconBook2 className="w-[18px] h-[18px]" />,
  },
  {
    id: "history",
    label: "History",
    icon: <IconHistory className="w-[18px] h-[18px]" />,
  },
  {
    id: "ai",
    label: "AI",
    icon: <IconSparkles className="w-[18px] h-[18px]" />,
  },
  {
    id: "apps",
    label: "Apps",
    icon: <IconApps className="w-[18px] h-[18px]" />,
  },
  {
    id: "appearance",
    label: "Appearance",
    icon: <IconPalette className="w-[18px] h-[18px]" />,
  },
  {
    id: "general",
    label: "General",
    icon: <IconAdjustmentsHorizontal className="w-[18px] h-[18px]" />,
  },
  {
    id: "about",
    label: "About",
    icon: <IconInfoCircle className="w-[18px] h-[18px]" />,
  },
];

const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70 focus-visible:ring-inset";

/** Minimize + close buttons for the undecorated window. */
function WindowControls() {
  const win = getCurrentWebviewWindow();
  return (
    <div className="flex items-center">
      <button
        onClick={() => win.minimize()}
        aria-label="Minimize"
        className={`w-10 h-8 flex items-center justify-center text-zinc-500 hover:text-white hover:bg-white/[0.06] transition-colors ${FOCUS_RING}`}
      >
        <IconMinus size={14} stroke={1.5} />
      </button>
      <button
        onClick={() => win.close()}
        aria-label="Close"
        className={`w-10 h-8 flex items-center justify-center text-zinc-500 hover:text-white hover:bg-red-500/80 transition-colors ${FOCUS_RING}`}
      >
        <IconX size={14} stroke={1.5} />
      </button>
    </div>
  );
}

/** Full-width title bar for the screens without a sidebar (loading, onboarding, blocked, the tour and Test dictation). */
function TitleBar() {
  return (
    <div
      data-tauri-drag-region
      className="flex items-center justify-between h-8 px-3 bg-dark-base select-none shrink-0"
    >
      <div data-tauri-drag-region className="flex-1 h-full flex items-center">
        <LogoMark className="w-[18px]" />
      </div>
      <WindowControls />
    </div>
  );
}

function Sidebar({
  activeTab,
  onTabChange,
  version,
  updateTo,
}: {
  activeTab: Tab;
  onTabChange: (tab: Tab) => void;
  version: string;
  /** A newer version is ready to install. */
  updateTo: string | null;
}) {
  return (
    <aside className="w-[184px] flex flex-col shrink-0 bg-dark-surface border-r border-white/[0.06] select-none">
      {/* Brand row doubles as the window drag handle */}
      <div data-tauri-drag-region className="flex items-center gap-2.5 h-14 px-5 shrink-0">
        <LogoMark className="w-[26px]" />
        <span
          className="text-[15px] font-medium text-zinc-100 tracking-tight pointer-events-none"
          style={{ fontFamily: "'Poppins', sans-serif" }}
        >
          Voki
        </span>
      </div>

      <nav aria-label="Settings sections" className="flex-1 flex flex-col gap-0.5 px-3 pt-3">
        {TABS.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => onTabChange(tab.id)}
              aria-current={active ? "page" : undefined}
              className={`w-full flex items-center gap-3 h-9 px-3 rounded-lg text-[13px] font-medium transition-colors ${FOCUS_RING} ${
                active
                  ? "bg-accent/[0.14] text-white [&>svg]:text-accent-light"
                  : "text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04] [&>svg]:text-zinc-500 hover:[&>svg]:text-zinc-300"
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          );
        })}
      </nav>

      <div className="px-3 pb-3">
        {updateTo ? (
          <button
            onClick={() => onTabChange("about")}
            className={`w-full flex items-center gap-2 h-8 px-3 rounded-lg text-xs font-medium text-accent-light bg-accent/[0.12] hover:bg-accent/[0.2] transition-colors ${FOCUS_RING}`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-accent-light shrink-0" />
            Update to {updateTo}
          </button>
        ) : (
          <p className="h-8 px-3 flex items-center text-[11px] text-zinc-400 tabular-nums">
            {version ? `Version ${version}` : " "}
          </p>
        )}
      </div>
    </aside>
  );
}

function RecordingTab({ settings, onUpdate }: TabProps) {
  return (
    <div>
      {/* Shortcut: the hotkey leads the page, its mode qualifies it */}
      <section className="space-y-5">
        <HotkeyPicker
          value={settings.hotkey}
          onChange={(hotkey) => onUpdate("hotkey", hotkey)}
        />
        <Field
          label="Hotkey mode"
          description={
            settings.hotkeyMode === "toggle"
              ? "Press the hotkey once to start recording and again to stop."
              : "Hold the hotkey while you speak. Release it to transcribe."
          }
        >
          <Segmented<HotkeyMode>
            label="Hotkey mode"
            value={settings.hotkeyMode}
            onChange={(mode) => onUpdate("hotkeyMode", mode)}
            options={[
              { value: "hold", label: "Hold to talk" },
              { value: "toggle", label: "Toggle on/off" },
            ]}
          />
        </Field>
      </section>


      <Divider />

      <section className="space-y-6">
        <AudioDeviceSelect
          value={settings.microphone}
          onChange={(v) => onUpdate("microphone", v)}
        />
        <Toggle
          checked={settings.enablePreBuffer}
          onChange={(v) => onUpdate("enablePreBuffer", v)}
          label="Capture the moment before you press the hotkey"
          description="Keeps the microphone open in the background while Voki runs, so your first word is never cut off. Off: the microphone opens only while you dictate."
        />
      </section>

      <Divider />

      <Toggle
        checked={settings.focusMode}
        onChange={(v) => onUpdate("focusMode", v)}
        label="Focus mode"
        description="Lower system volume while recording to reduce background noise"
      />

      <Divider />

      <PasteHotkeys settings={settings} onUpdate={onUpdate} />
    </div>
  );
}

function Divider() {
  return <hr className="my-7 border-0 h-px bg-white/[0.06]" />;
}

export function WhisperModelStatus({
  selectedModel,
  onSelectModel,
  languages,
}: {
  selectedModel: string;
  onSelectModel: (id: string) => void;
  languages: string[];
}) {
  const [models, setModels] = useState<WhisperModelInfo[]>([]);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);

  const refreshModels = useCallback(async () => {
    const list = await listWhisperModels();
    setModels(list);
    return list;
  }, []);

  // Auto-select first downloaded model if current selection isn't downloaded
  useEffect(() => {
    if (models.length === 0) return;
    const selected = models.find((m) => m.id === selectedModel);
    if (!selected?.downloaded) {
      const firstDownloaded = models.find((m) => m.downloaded);
      if (firstDownloaded) onSelectModel(firstDownloaded.id);
    }
  }, [models, selectedModel, onSelectModel]);

  useEffect(() => {
    refreshModels();

    const unlistenStart = listen<string>("whisper-download-start", (e) => {
      setDownloading(e.payload);
      setProgress(null);
    });
    const unlistenProgress = listen<WhisperDownloadProgress>(
      "whisper-download-progress",
      (e) => {
        const { downloaded, total } = e.payload;
        if (total > 0) setProgress(Math.floor((downloaded / total) * 100));
      },
    );
    const unlistenComplete = listen<string>(
      "whisper-download-complete",
      (e) => {
        setDownloading(null);
        setProgress(null);
        // If this is the first model downloaded, auto-select it
        refreshModels().then(() => {
          setModels((prev) => {
            const downloadedCount = prev.filter(
              (m) => m.downloaded || m.id === e.payload,
            ).length;
            if (downloadedCount === 1) onSelectModel(e.payload);
            return prev;
          });
        });
      },
    );

    return () => {
      unlistenStart.then((fn) => fn());
      unlistenProgress.then((fn) => fn());
      unlistenComplete.then((fn) => fn());
    };
  }, [refreshModels, onSelectModel]);

  const handleDownload = async (modelId: string) => {
    setDownloading(modelId);
    try {
      await downloadWhisperModel(modelId);
      await refreshModels();
    } catch {
      setDownloading(null);
      setProgress(null);
    }
  };

  const handleDelete = async (modelId: string) => {
    try {
      await deleteWhisperModel(modelId);
      await refreshModels();
      // If the deleted model was selected, pick another downloaded model
      if (selectedModel === modelId) {
        const updated = await listWhisperModels();
        const firstDownloaded = updated.find((m) => m.downloaded);
        if (firstDownloaded) onSelectModel(firstDownloaded.id);
      }
    } catch { /* ignore */ }
  };

  if (models.length === 0) return null;

  return (
    <div>
      <p id="whisper-model-label" className="text-sm font-medium text-zinc-100 mb-2">Model</p>
      <div
        role="radiogroup"
        aria-labelledby="whisper-model-label"
        className="rounded-xl border border-white/[0.08] bg-dark-surface divide-y divide-white/[0.06] overflow-hidden"
      >
        {modelsForLanguages(models, languages, [selectedModel]).map((m) => {
          const selected = m.downloaded && selectedModel === m.id;
          const isDownloading = downloading === m.id;
          const meta = (
            <span className="block text-xs text-zinc-400 mt-0.5">
              {m.size_label.replace("~", "")}
              {m.note && <span className="text-accent-light"> · {m.note}</span>}
            </span>
          );
          return (
            <div
              key={m.id}
              className={`relative flex items-center gap-3 pr-3 transition-colors ${
                selected ? "bg-accent/[0.1]" : ""
              }`}
            >
              {m.downloaded ? (
                <button
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onSelectModel(m.id)}
                  className={`flex-1 flex items-center gap-3 min-w-0 pl-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-light/70 ${
                    selected ? "" : "hover:bg-white/[0.03]"
                  }`}
                >
                  <span
                    className={`w-4 h-4 shrink-0 rounded-full border-2 flex items-center justify-center transition-colors ${
                      selected ? "border-accent-light" : "border-zinc-600"
                    }`}
                  >
                    {selected && <span className="w-1.5 h-1.5 rounded-full bg-accent-light" />}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-zinc-100">{m.name}</span>
                    {meta}
                  </span>
                </button>
              ) : (
                <div className="flex-1 flex items-center gap-3 min-w-0 pl-4 py-3">
                  <span className="w-4 h-4 shrink-0 rounded-full border-2 border-dashed border-zinc-700" />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-zinc-300">{m.name}</span>
                    {meta}
                  </span>
                </div>
              )}

              {m.downloaded ? (
                <button
                  type="button"
                  onClick={() => handleDelete(m.id)}
                  disabled={downloading !== null}
                  aria-label={`Delete ${m.name} model`}
                  title="Delete model"
                  className="w-8 h-8 shrink-0 flex items-center justify-center rounded-md text-zinc-500 hover:text-red-400 hover:bg-red-500/[0.08] transition-colors disabled:opacity-40 disabled:pointer-events-none outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70"
                >
                  <IconTrash className="w-4 h-4" />
                </button>
              ) : isDownloading ? (
                <span className="text-xs text-zinc-300 tabular-nums" aria-live="polite">
                  {progress !== null ? `${progress}%` : "Starting…"}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => handleDownload(m.id)}
                  disabled={downloading !== null}
                  className="h-8 shrink-0 flex items-center gap-1.5 px-3 rounded-md text-xs font-medium text-accent-light bg-accent/[0.1] hover:bg-accent/[0.18] hover:text-white transition-colors disabled:opacity-40 disabled:pointer-events-none outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70"
                >
                  <IconDownload className="w-4 h-4" />
                  Download
                </button>
              )}

              {isDownloading && (
                <span
                  className="absolute left-0 bottom-0 h-0.5 bg-accent-light transition-[width] duration-300"
                  style={{ width: `${progress ?? 2}%` }}
                />
              )}
            </div>
          );
        })}
      </div>
      <p className="text-xs leading-relaxed text-zinc-400 mt-2">
        Larger models are more accurate but take longer to download and use more memory.
      </p>
    </div>
  );
}

function SpeechTab({ settings, onUpdate }: TabProps) {
  return (
    <div>
      <LanguageSettings settings={settings} onUpdate={onUpdate} />

      <Divider />

      <section className="space-y-6">
        <EngineChoice
          value={settings.sttEngine}
          onChange={(v) => onUpdate("sttEngine", v)}
        />

        {settings.sttEngine === "cloud" && (
          <ApiKeyInput
            id="deepgram-key"
            value={settings.deepgramApiKey}
            onChange={(key) => onUpdate("deepgramApiKey", key)}
          />
        )}

        {settings.sttEngine === "local" && (
          <WhisperModelStatus
            selectedModel={settings.whisperModel || "small"}
            onSelectModel={(id) => onUpdate("whisperModel", id)}
            languages={settings.languages}
          />
        )}

        {settings.sttEngine === "local" && <ModelPerLanguage settings={settings} onUpdate={onUpdate} />}
      </section>

      {settings.sttEngine === "local" && (
        <>
          <Divider />
          <Toggle
            checked={settings.keepModelLoaded}
            onChange={(v) => onUpdate("keepModelLoaded", v)}
            label="Keep model loaded"
            description="Always ready for instant dictation. Otherwise the model is freed after 30 minutes idle (uses 0.5-1.6 GB of memory while loaded)"
          />
        </>
      )}
    </div>
  );
}

const IS_MAC = navigator.userAgent.includes("Mac");

/** How Voki looks: theme and the recording overlay. */
function AppearanceTab({ settings, onUpdate }: TabProps) {
  const [overlayPos, setOverlayPos] = useState<{ x: number; y: number } | null>(null);
  const [resetting, setResetting] = useState(false);

  useEffect(() => {
    loadOverlayPosition().then(setOverlayPos);
  }, []);

  const handleResetPosition = async () => {
    setResetting(true);
    await resetOverlayPosition();
    setOverlayPos(null);
    setTimeout(() => setResetting(false), 600);
  };

  return (
    <div>
      <OverlayThemePicker
        value={settings.overlayTheme || "equalizer"}
        color={settings.theme || "lunar"}
        onChange={(t) => onUpdate("overlayTheme", t)}
      />

      <div className="mt-6">
        <ColorPicker value={settings.theme || "lunar"} onChange={(c) => onUpdate("theme", c)} />
      </div>

      <Divider />

      <section aria-labelledby="on-overlay" className="space-y-6">
        {/* Its own block: a negative margin here cancelled the gap and overlapped the first label */}
        <h3 id="on-overlay" className="text-sm font-medium text-zinc-100">
          On the overlay
        </h3>
        <Toggle
          checked={settings.showRecordingTime ?? false}
          onChange={(v) => onUpdate("showRecordingTime", v)}
          label="Show recording time"
          description="Turn off to give the whole pill to the theme."
        />

        <Toggle
          checked={settings.livePreview ?? false}
          onChange={(v) => onUpdate("livePreview", v)}
          label="Show words while you speak"
          description={
            settings.sttEngine === "local"
              ? "See your words above the overlay as you speak. They may change a little as Voki hears more; the final text is pasted when you stop. Uses more of your computer while you speak."
              : "See your words above the overlay as you speak. They may change a little as Voki hears more; the final text is pasted when you stop."
          }
        />

        <div className="flex items-center justify-between gap-6">
          <div>
            <p className="text-sm font-medium text-zinc-100">Overlay position</p>
            <p className="text-xs leading-relaxed text-zinc-400 mt-1">
              {overlayPos ? "Moved from the default." : "Centered on screen."}{" "}
              Drag the overlay while recording to move it.
            </p>
          </div>
          <button
            type="button"
            onClick={handleResetPosition}
            disabled={resetting || !overlayPos}
            className={`h-8 shrink-0 flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-white/[0.08] text-zinc-200 hover:bg-white/[0.06] hover:border-white/[0.16] transition-colors disabled:opacity-40 disabled:pointer-events-none ${FOCUS_RING}`}
          >
            {resetting ? (
              <IconCheck className="w-4 h-4 text-emerald-400" />
            ) : (
              <IconRotate className="w-4 h-4" />
            )}
            {resetting ? "Reset" : "Reset position"}
          </button>
        </div>
      </section>
    </div>
  );
}

/** How Voki behaves around the rest of the system. */
function GeneralTab({ settings, onUpdate, onReset }: TabProps & { onReset: () => Promise<void> }) {
  // The OS login item is the source of truth (it can be changed outside Voki)
  useEffect(() => {
    isAutostartEnabled()
      .then((enabled) => {
        if (enabled !== settings.autoStart) onUpdate("autoStart", enabled);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      <section className="space-y-6">
        <Toggle
          checked={settings.autoPaste}
          onChange={(v) => onUpdate("autoPaste", v)}
          label="Auto-paste"
          description={`Paste the text into the active app after transcribing. ${IS_MAC ? "Option+Shift+V" : "Alt+Shift+V"} turns this on or off from anywhere.`}
        />
        {settings.autoPaste && (
          <Toggle
            checked={settings.restoreClipboard}
            onChange={(v) => onUpdate("restoreClipboard", v)}
            label="Keep my clipboard"
            description="After pasting, put back what you had copied before. Anything you copy in the meantime is left alone."
          />
        )}
        <Toggle
          checked={settings.autoStart}
          onChange={(v) => onUpdate("autoStart", v)}
          label={IS_MAC ? "Open at login" : "Start with Windows"}
          description="Launch Voki when you sign in"
        />
      </section>

      <Divider />

      <FactoryReset onReset={onReset} />
    </div>
  );
}

/**
 * Two-step reset: the first click only opens a confirmation in place, with
 * Cancel focused, so a misclick never wipes anything.
 */
function FactoryReset({ onReset }: { onReset: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
    else if (wasConfirming.current) openRef.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  if (!confirming) {
    return (
      <div className="flex items-center justify-between gap-6">
        <div>
          <p className="text-sm font-medium text-zinc-100">Reset all settings</p>
          <p className="text-xs leading-relaxed text-zinc-400 mt-1">
            Restore every setting to its default and run the first-time setup again.
          </p>
        </div>
        <button
          ref={openRef}
          type="button"
          onClick={() => setConfirming(true)}
          className={`h-8 shrink-0 flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-red-500/30 text-red-300 hover:bg-red-500/[0.1] hover:border-red-500/50 transition-colors ${FOCUS_RING}`}
        >
          <IconRotate className="w-4 h-4" />
          Reset…
        </button>
      </div>
    );
  }

  return (
    <div
      role="alertdialog"
      aria-labelledby="reset-title"
      aria-describedby="reset-desc"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) setConfirming(false);
      }}
      className="rounded-xl border border-red-500/30 bg-red-500/[0.06] p-4"
    >
      <p id="reset-title" className="flex items-center gap-2 text-sm font-medium text-red-100">
        <IconAlertTriangle size={15} className="shrink-0 text-red-400" />
        Reset all settings?
      </p>
      <p id="reset-desc" className="text-xs leading-relaxed text-zinc-300 mt-2">
        Your hotkey, theme, language, AI and translation choices and saved API keys will be cleared, and
        the first-time setup will start. Downloaded speech models stay on this computer.
      </p>
      <div className="flex justify-end gap-2 mt-4">
        <button
          ref={cancelRef}
          type="button"
          disabled={busy}
          onClick={() => setConfirming(false)}
          className={`h-8 px-3.5 rounded-lg text-xs font-medium border border-white/[0.12] text-zinc-100 hover:bg-white/[0.06] transition-colors disabled:opacity-40 ${FOCUS_RING}`}
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onReset();
            } finally {
              setBusy(false);
            }
          }}
          className={`h-8 px-3.5 rounded-lg text-xs font-semibold bg-red-500 text-white hover:bg-red-400 transition-colors disabled:opacity-60 ${FOCUS_RING}`}
        >
          {busy ? "Resetting…" : "Reset settings"}
        </button>
      </div>
    </div>
  );
}

interface TabProps {
  settings: AppSettings;
  onUpdate: <K extends keyof AppSettings>(
    key: K,
    value: AppSettings[K],
  ) => void;
}

const TAB_TITLES: Record<Tab, string> = {
  recording: "Recording",
  speech: "Speech",
  dictionary: "Dictionary",
  history: "History",
  ai: "AI",
  apps: "Apps",
  appearance: "Appearance",
  general: "General",
  about: "About",
};

function useSttReady(settings: AppSettings, settingsLoaded: boolean) {
  const [localReady, setLocalReady] = useState<boolean | null>(null);

  useEffect(() => {
    if (!settingsLoaded) return;
    if (settings.sttEngine !== "local") {
      setLocalReady(null);
      return;
    }
    listWhisperModels().then((models) => {
      setLocalReady(models.some((m) => m.downloaded));
    }).catch(() => setLocalReady(false));
  }, [settingsLoaded, settings.sttEngine, settings.whisperModel]);

  // Listen for model downloads completing
  useEffect(() => {
    if (settings.sttEngine !== "local") return;
    const unlisten = listen("whisper-download-complete", () => {
      listWhisperModels().then((models) => {
        setLocalReady(models.some((m) => m.downloaded));
      }).catch(() => {});
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [settings.sttEngine]);

  if (!settingsLoaded) return null;
  if (settings.sttEngine === "cloud" && !settings.deepgramApiKey) return "cloud";
  if (settings.sttEngine === "local" && localReady === false) return "local";
  return null;
}

export function Settings() {
  const { settings, settingsLoaded, updateSetting, resetAllSettings } = useSettings();
  const updater = useUpdater(settingsLoaded ? settings.autoCheckUpdates !== false : undefined);
  const [activeTab, setActiveTab] = useState<Tab>("recording");
  // The tour or Test dictation, shown full window in place of the tabs; `from` is the tab to go back to
  const [view, setView] = useState<{ kind: "tour" | "test"; from: Tab } | null>(null);
  const openView = (kind: "tour" | "test") => setView({ kind, from: activeTab });
  const closeView = (tab?: Tab) => {
    if (view) setActiveTab(tab ?? view.from);
    setView(null);
  };
  // Computed from the current settings: AI set up on the cleanup card adds the transform card
  const features = tourFeatures({ mac: IS_MAC, version: updater.currentVersion }, settings);
  // The header fades into the page once it scrolls under it
  const mainRef = useRef<HTMLElement>(null);
  const [scrolled, setScrolled] = useState(false);
  // Each tab, and the tabs again after a view, opens at its top (before paint, so the old position never shows)
  useLayoutEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0;
    setScrolled(false);
  }, [activeTab, view]);
  const sttIssue = useSttReady(settings, settingsLoaded);

  if (!settingsLoaded) {
    return (
      <div className="flex flex-col h-full bg-dark-base">
        <TitleBar />
        <div className="flex items-center justify-center flex-1">
          <div className="w-5 h-5 rounded-full gradient-orb gradient-orb-animate" />
        </div>
      </div>
    );
  }

  if (updater.blocked) {
    return (
      <div className="flex flex-col h-full bg-dark-base text-white">
        <TitleBar />
        <BlockedScreen updater={updater} />
      </div>
    );
  }

  if (!settings.onboardingCompleted) {
    return (
      <div className="flex flex-col h-full bg-dark-base text-white">
        <TitleBar />
        <Onboarding
          settings={settings}
          onUpdate={updateSetting}
          version={updater.currentVersion}
          onComplete={(tab) => {
            updateSetting("onboardingCompleted", true);
            if (tab) setActiveTab(tab);
          }}
        />
      </div>
    );
  }

  if (view) {
    return (
      <div className="flex flex-col h-full bg-dark-base text-white">
        <TitleBar />
        {view.kind === "tour" ? (
          <Tour
            features={features}
            settings={settings}
            onUpdate={updateSetting}
            onFinish={() => closeView()}
            onOpenTab={(tab) => closeView(tab)}
          />
        ) : (
          <TestDictation
            settings={settings}
            onUpdate={updateSetting}
            mode="standalone"
            onDone={() => closeView()}
            onSkip={() => closeView()}
            onOpenSpeech={() => closeView("speech")}
          />
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full bg-dark-base text-white">
      <Sidebar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        version={updater.currentVersion}
        updateTo={updater.status === "available" ? updater.newVersion : null}
      />
      <div className="relative flex flex-col flex-1 min-w-0">
        {/* Page header shares the brand row's height so both start on one line; it's
            also the drag handle and stays put while the page scrolls. */}
        <header data-tauri-drag-region className="flex items-center h-14 px-8 shrink-0 select-none">
          <h1 className="text-lg font-semibold tracking-tight text-white pointer-events-none">
            {TAB_TITLES[activeTab]}
          </h1>
        </header>
        <div className="absolute top-0 right-0">
          <WindowControls />
        </div>
        <div
          aria-hidden
          className={`pointer-events-none absolute left-0 right-[5px] top-14 z-10 h-9 bg-linear-to-b from-dark-base via-dark-base/70 to-transparent transition-opacity duration-200 ${
            scrolled ? "opacity-100" : "opacity-0"
          }`}
        />
        <main
          ref={mainRef}
          onScroll={(e) => {
            const s = e.currentTarget.scrollTop > 0;
            if (s !== scrolled) setScrolled(s);
          }}
          className="flex-1 overflow-y-auto px-8 pt-3 pb-10"
        >
          <UpdatedBanner updater={updater} onTour={settings.tourSeen ? undefined : () => openView("tour")} />
          {sttIssue && (
            <button
              onClick={() => {
                setActiveTab("speech");
                // The key field or the model list, once the Speech tab has rendered
                requestAnimationFrame(() =>
                  document.getElementById(sttIssue === "cloud" ? "deepgram-key" : "whisper-model-label")?.scrollIntoView({ behavior: "smooth", block: "center" }),
                );
              }}
              className={`w-full flex items-center gap-2.5 px-3.5 py-2.5 mb-6 rounded-lg bg-amber-500/[0.07] border border-amber-500/20 text-left transition-colors hover:bg-amber-500/[0.12] ${FOCUS_RING}`}
            >
              <IconAlertTriangle size={15} className="shrink-0 text-amber-400" />
              <span className="text-xs text-amber-200">
                {sttIssue === "cloud"
                  ? activeTab === "speech"
                    ? "Recording unavailable: add your Deepgram API key below."
                    : "Recording unavailable: add your Deepgram API key in Speech."
                  : activeTab === "speech"
                    ? "Recording unavailable: download a model below."
                    : "Recording unavailable: download a model in Speech."}
              </span>
            </button>
          )}
          <div>
            {activeTab === "recording" && (
              <RecordingTab settings={settings} onUpdate={updateSetting} />
            )}
            {activeTab === "speech" && (
              <SpeechTab settings={settings} onUpdate={updateSetting} />
            )}
            {activeTab === "dictionary" && (
              <DictionaryTab settings={settings} onUpdate={updateSetting} />
            )}
            {activeTab === "history" && (
              <HistoryTab settings={settings} onUpdate={updateSetting} />
            )}
            {activeTab === "apps" && <AppsTab settings={settings} onUpdate={updateSetting} onOpenTab={setActiveTab} />}
            {activeTab === "ai" && (
              <AiTab settings={settings} onUpdate={updateSetting} />
            )}
            {activeTab === "appearance" && (
              <AppearanceTab settings={settings} onUpdate={updateSetting} />
            )}
            {activeTab === "general" && (
              <GeneralTab settings={settings} onUpdate={updateSetting} onReset={async () => { await resetAllSettings(); setActiveTab("recording"); }} />
            )}
            {activeTab === "about" && (
              <AboutTab
                updater={updater}
                settings={settings}
                onUpdate={updateSetting}
                onOpenTab={setActiveTab}
                onTour={() => openView("tour")}
                onTest={() => openView("test")}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
