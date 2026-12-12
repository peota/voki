import { useState, useEffect, useRef } from "react";
import { Field, Segmented, EngineChoice } from "./PreferencesForm";
import { MyLanguages, systemLanguages } from "./LanguageSettings";
import { firstRunLanguages, starterModel, type StarterModel } from "../../lib/languages";
import { ApiKeyInput } from "./ApiKeyInput";
import { HotkeyPicker, Keycaps } from "./HotkeyPicker";
import { isWhisperReady, downloadWhisperModel } from "../../lib/stt";
import type { WhisperDownloadProgress } from "../../lib/stt";
import { listen } from "@tauri-apps/api/event";
import type { AppSettings, HotkeyMode } from "../../stores/appStore";
import { IconCheck, IconDownload } from "@tabler/icons-react";
import { AppIcon } from "../AppIcon";
import { TestDictation } from "../tour/TestDictation";
import { Tour } from "../tour/Tour";
import { IS_MAC, type TourTab } from "../tour/parts";
import { tourFeatures } from "../../lib/features";

/** Download row for the model a new install starts with, with live progress. */
function StarterModelRow({
  model,
  smaller,
  onModelReady,
  onStarted,
  onDownloading,
  onPickSmaller,
}: {
  model: StarterModel;
  smaller: StarterModel | null;
  onModelReady: (id: string) => void;
  onStarted: () => void;
  onDownloading: (on: boolean) => void;
  onPickSmaller: () => void;
}) {
  const [status, setStatus] = useState<"checking" | "not_downloaded" | "downloading" | "ready">("checking");
  const [progress, setProgress] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    onDownloading(status === "downloading");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  useEffect(() => {
    isWhisperReady(model.id).then((ready) => {
      setStatus(ready ? "ready" : "not_downloaded");
      if (ready) onModelReady(model.id);
    });
    const unlistenStart = listen<string>("whisper-download-start", (e) => e.payload === model.id && setStatus("downloading"));
    const unlistenProgress = listen<WhisperDownloadProgress>("whisper-download-progress", (e) => {
      const { id, downloaded, total } = e.payload;
      if (id === model.id && total > 0) setProgress(Math.floor((downloaded / total) * 100));
    });
    const unlistenComplete = listen<string>("whisper-download-complete", (e) => {
      if (e.payload !== model.id) return;
      setStatus("ready");
      onModelReady(model.id);
    });
    return () => {
      unlistenStart.then((fn) => fn());
      unlistenProgress.then((fn) => fn());
      unlistenComplete.then((fn) => fn());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model.id]);

  const handleDownload = async () => {
    onStarted();
    setStatus("downloading");
    setFailed(false);
    setProgress(null);
    try {
      await downloadWhisperModel(model.id);
    } catch {
      setStatus("not_downloaded");
      setFailed(true);
    }
  };

  if (status === "checking") return <div className="h-[62px]" />;

  return (
    <div>
      <div className="relative flex items-center justify-between gap-3 h-[62px] px-4 rounded-xl border border-white/[0.08] bg-dark-surface overflow-hidden">
        <div>
          <p className="text-[13px] font-medium text-zinc-100">{model.name} model</p>
          <p className="text-xs text-zinc-400 mt-0.5">
            {model.size} · {model.why}
          </p>
        </div>
        {status === "ready" && (
          <span className="flex items-center gap-1.5 text-xs font-medium text-emerald-300">
            <IconCheck className="w-4 h-4" />
            Ready
          </span>
        )}
        {status === "downloading" && (
          <span className="text-xs text-zinc-300 tabular-nums" aria-live="polite">
            {progress !== null ? `${progress}%` : "Starting…"}
          </span>
        )}
        {status === "not_downloaded" && (
          <button
            type="button"
            onClick={handleDownload}
            className="h-8 shrink-0 flex items-center gap-1.5 px-3 rounded-md text-xs font-medium text-accent-light bg-accent/[0.12] hover:bg-accent/[0.2] hover:text-white transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70"
          >
            <IconDownload className="w-4 h-4" />
            Download
          </button>
        )}
        {status === "downloading" && (
          <span
            className="absolute left-0 bottom-0 h-0.5 bg-accent-light transition-[width] duration-300"
            style={{ width: `${progress ?? 2}%` }}
          />
        )}
      </div>
      {failed ? (
        <p role="alert" className="text-xs text-red-300 mt-2">
          Download failed. Check your connection and try again.
        </p>
      ) : (
        <p className="text-xs leading-relaxed text-zinc-400 mt-2">
          Chosen for your main language. Other models are in Settings → Speech.
          {smaller && status === "not_downloaded" && (
            <>
              {" "}
              <button
                type="button"
                onClick={onPickSmaller}
                className="rounded text-zinc-300 underline decoration-white/25 underline-offset-2 hover:text-white hover:decoration-white/60 outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70"
              >
                Smaller download: {smaller.name}, {smaller.size}
              </button>
            </>
          )}
        </p>
      )}
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={`step-${n}`}>
      <h2 id={`step-${n}`} className="flex items-center gap-2.5 text-[15px] font-semibold text-white mb-5">
        <span className="w-6 h-6 rounded-full bg-accent/[0.16] text-accent-light text-xs font-semibold flex items-center justify-center tabular-nums">
          {n}
        </span>
        {title}
      </h2>
      <div className="space-y-5">{children}</div>
    </section>
  );
}

interface OnboardingProps {
  settings: AppSettings;
  onUpdate: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
  /** The end of onboarding (sets onboardingCompleted). With a tab, Settings opens on it. */
  onComplete: (tab?: TourTab) => void;
  /** The running app's version (for the tour's cards). */
  version: string;
}

/**
 * Setup (speech + hotkey) → Try it → the optional tour → Settings. The step isn't
 * saved: closing the window only hides it and keeps the step, but if Voki quits
 * midway the next launch starts over at setup, with the settings already made kept. onboardingCompleted is set only at the very end.
 * Skip test leads on to the tour (it's offered next, and has its own Skip tour);
 * Finish anyway and Start using Voki end onboarding.
 */
export function Onboarding({ settings, onUpdate, onComplete, version }: OnboardingProps) {
  const [step, setStep] = useState<"setup" | "test" | "tour">("setup");
  // Computed from the current settings: AI set up on the cleanup card adds the transform card
  const features = tourFeatures({ mac: IS_MAC, version }, settings);
  // A model that is on disk (set as whisperModel when found or downloaded), and one downloading now
  const [readyModel, setReadyModel] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const readyRef = useRef<string | null>(null);
  const local = settings.sttEngine === "local";
  const canProceed = local ? readyModel !== null : settings.deepgramApiKey.trim().length > 0;

  // A new install starts with the languages set up on this computer, unless
  // they were already changed from the default
  const languagesRef = useRef(settings.languages);
  languagesRef.current = settings.languages;
  useEffect(() => {
    systemLanguages().then((found) => {
      const first = firstRunLanguages(found);
      const current = languagesRef.current;
      if (first && current.length === 1 && current[0] === "en") onUpdate("languages", first);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The model follows the main language until a download starts or a smaller one is picked
  const auto = starterModel(settings.languages);
  const [pinned, setPinned] = useState<StarterModel | null>(null);
  const starter = pinned ?? auto.model;
  const smaller = pinned ? null : auto.smaller;

  if (step === "test") {
    return (
      <TestDictation
        settings={settings}
        onUpdate={onUpdate}
        mode="onboarding"
        onBack={() => setStep("setup")}
        onDone={(failed) => (failed ? onComplete() : setStep("tour"))}
        onSkip={() => setStep("tour")}
        onStartUsing={() => onComplete()}
      />
    );
  }

  if (step === "tour") {
    return (
      <Tour
        features={features}
        settings={settings}
        onUpdate={onUpdate}
        onFinish={() => onComplete()}
        onOpenTab={(tab) => onComplete(tab)}
        onBack={() => setStep("test")}
      />
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="flex-1 overflow-y-auto">
        <div className="w-full max-w-[460px] mx-auto px-6 pt-4 pb-10">
          <header className="flex items-center gap-4 mb-9">
            <AppIcon size={52} />
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-white">Welcome to Voki</h1>
              <p className="text-[13px] text-zinc-400 mt-0.5">
                Set up speech and a hotkey, then try a dictation.
              </p>
            </div>
          </header>

          <Step n={1} title="Speech">
            <MyLanguages settings={settings} onUpdate={onUpdate} />
            <EngineChoice value={settings.sttEngine} onChange={(v) => onUpdate("sttEngine", v)} />
            {settings.sttEngine === "local" ? (
              <StarterModelRow
                key={starter.id}
                model={starter}
                smaller={smaller}
                onModelReady={(id) => {
                  // A different starter (Hebrew Turbo after seeding, "Smaller download") is saved; the same
                  // row remounting after Back from Try it isn't, so a model picked in its fix panel stays
                  if (readyRef.current !== id) onUpdate("whisperModel", id);
                  readyRef.current = id;
                  setReadyModel(id);
                }}
                onDownloading={setDownloading}
                onStarted={() => setPinned(starter)}
                onPickSmaller={() => smaller && setPinned(smaller)}
              />
            ) : (
              <ApiKeyInput
                value={settings.deepgramApiKey}
                onChange={(key) => onUpdate("deepgramApiKey", key)}
              />
            )}
          </Step>

          <hr className="my-9 border-0 h-px bg-white/[0.06]" />

          <Step n={2} title="Hotkey">
            <HotkeyPicker value={settings.hotkey} onChange={(hotkey) => onUpdate("hotkey", hotkey)} />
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
          </Step>
        </div>
      </div>

      {/* Always-visible finish bar */}
      <footer className="shrink-0 border-t border-white/[0.06] bg-dark-base">
        <div className="w-full max-w-[460px] mx-auto px-6 py-4 flex items-center justify-between gap-4">
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-zinc-400">
            {canProceed ? (
              <>
                Then {settings.hotkeyMode === "toggle" ? "press" : "hold"}
                <Keycaps hotkey={settings.hotkey} />
                and speak.
              </>
            ) : local ? (
              downloading ? (
                "Downloading the model. Pick your hotkey meanwhile."
              ) : (
                "Download the model to continue."
              )
            ) : (
              "Add your Deepgram API key to continue."
            )}
          </p>
          <button
            type="button"
            onClick={() => setStep("test")}
            disabled={!canProceed}
            className="h-10 shrink-0 px-5 rounded-lg text-sm font-semibold bg-accent-light text-zinc-950 hover:bg-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-accent-light outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70 focus-visible:ring-offset-2 focus-visible:ring-offset-dark-base"
          >
            Next: try it
          </button>
        </div>
      </footer>
    </div>
  );
}
