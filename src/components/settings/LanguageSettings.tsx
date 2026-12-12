import { useEffect, useId, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { IconPlus, IconX } from "@tabler/icons-react";
import type { AppSettings } from "../../stores/appStore";
import { deepgramPlan, findLanguage, languageList, languageName, languageSuggestions, modelsForLanguages, nativeName, type LanguageMode } from "../../lib/languages";
import { Field, Segmented } from "./PreferencesForm";
import { downloadWhisperModel, listWhisperModels, type WhisperDownloadProgress, type WhisperModelInfo } from "../../lib/stt";

const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70 focus-visible:ring-inset";

interface WhisperLanguage {
  code: string;
  name: string;
}

let catalog: Promise<WhisperLanguage[]> | null = null;

/** Every language Whisper knows (from Rust), named in English. */
export function useWhisperLanguages(): WhisperLanguage[] {
  const [list, setList] = useState<WhisperLanguage[]>([]);
  useEffect(() => {
    catalog ??= invoke<WhisperLanguage[]>("whisper_languages")
      .then((l) => l.map((x) => ({ code: x.code, name: languageName(x.code) || x.name })))
      .catch(() => []);
    catalog.then(setList);
  }, []);
  return list;
}

let systemCatalog: Promise<string[]> | null = null;

/** The languages set up on this computer (preferred languages, then keyboards), read once from Rust. */
export function systemLanguages(): Promise<string[]> {
  systemCatalog ??= invoke<string[]>("system_languages").catch(() => []);
  return systemCatalog;
}

export function useSystemLanguages(): string[] {
  const [list, setList] = useState<string[]>([]);
  useEffect(() => {
    systemLanguages().then(setList);
  }, []);
  return list;
}

/** What each mode does, in the user's own language names. */
function modeDescription(mode: LanguageMode, languages: string[], cloud: boolean, cloudCanDetect: boolean): string {
  const main = languageName(languages[0]);
  const list = languageList(languages);
  if (mode === "fixed") return `Every dictation is transcribed as ${main}.`;
  if (mode === "detect") {
    if (cloud && cloudCanDetect) return `The cloud engine recognizes ${list}, even mixed in one sentence.`;
    if (cloud) return "";
    return `Voki listens and picks ${list} for each dictation. Very short clips use your keyboard language. Speak one language per dictation.`;
  }
  return `Uses the keyboard language of the app you're typing in (${list}). Otherwise ${main}, and Voki tells you.`;
}

interface LanguageSettingsProps {
  settings: AppSettings;
  onUpdate: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
}

/**
 * My languages: the list (first = main), languages found on this computer
 * that aren't in it yet (one click to add, or hide), and a box to add any.
 * Used in Settings → Speech and in onboarding.
 */
export function MyLanguages({ settings, onUpdate }: LanguageSettingsProps) {
  const languages = settings.languages?.length ? settings.languages : [settings.language || "en"];
  const all = useWhisperLanguages();
  const system = useSystemLanguages();
  const hidden = settings.hiddenLanguageSuggestions ?? [];
  const suggestions = languageSuggestions(system, languages, hidden);
  const [draft, setDraft] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const listId = useId();
  const errorId = useId();

  const add = () => {
    const code = findLanguage(draft, all.map((l) => l.code));
    if (!code) {
      // Keep what was typed, and say why
      setAddError(`No language called “${draft.trim()}”. Pick one from the list.`);
      return;
    }
    if (languages.includes(code)) {
      setAddError(`${languageName(code)} is already one of your languages.`);
      return;
    }
    onUpdate("languages", [...languages, code]);
    setDraft("");
    setAddError(null);
  };
  const remove = (code: string) => onUpdate("languages", languages.filter((l) => l !== code));
  const makeMain = (code: string) => onUpdate("languages", [code, ...languages.filter((l) => l !== code)]);

  return (
      <div>
        <p className="text-sm font-medium text-zinc-100">My languages</p>
        <p className="text-xs leading-relaxed text-zinc-400 mt-1">The languages you dictate in. The first is your main language.</p>
        <ul aria-label="My languages" className="mt-3 flex flex-wrap gap-1.5">
          {languages.map((code, i) => (
            <li
              key={code}
              className={`h-8 flex items-center gap-1 pl-3 pr-1 rounded-lg border text-[13px] ${
                i === 0 ? "border-accent/40 bg-accent/[0.1] text-white" : "border-white/[0.08] bg-white/[0.04] text-zinc-100"
              }`}
            >
              {languageName(code)}
              {i === 0 ? (
                <span className="ml-1 mr-1.5 text-[11px] text-accent-light">Main</span>
              ) : (
                <button
                  type="button"
                  onClick={() => makeMain(code)}
                  aria-label={`Make ${languageName(code)} the main language`}
                  className={`ml-1 h-6 px-1.5 rounded text-[11px] text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08] ${FOCUS_RING}`}
                >
                  Make main
                </button>
              )}
              {languages.length > 1 && (
                <button
                  type="button"
                  onClick={() => remove(code)}
                  aria-label={`Remove ${languageName(code)}`}
                  title="Remove"
                  className={`w-6 h-6 flex items-center justify-center rounded text-zinc-500 hover:text-zinc-100 hover:bg-white/[0.08] ${FOCUS_RING}`}
                >
                  <IconX className="w-3.5 h-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
        {suggestions.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-zinc-400">Also on this computer:</span>
            {suggestions.map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => onUpdate("languages", [...languages, code])}
                aria-label={`Add ${languageName(code)}`}
                className={`h-7 flex items-center gap-1 pl-1.5 pr-2.5 rounded-lg border border-dashed border-white/[0.16] text-[12.5px] text-zinc-200 hover:text-white hover:border-white/[0.3] hover:bg-white/[0.05] transition-colors ${FOCUS_RING}`}
              >
                <IconPlus className="w-3.5 h-3.5 text-zinc-400" />
                {languageName(code)}
              </button>
            ))}
            <button
              type="button"
              onClick={() => onUpdate("hiddenLanguageSuggestions", [...hidden, ...suggestions])}
              className={`h-7 px-2 rounded-lg text-xs text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] ${FOCUS_RING}`}
            >
              Don't suggest
            </button>
          </div>
        )}
        <form
          className="mt-3 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input
            value={draft}
            list={listId}
            dir="auto"
            aria-label="Add a language"
            aria-invalid={addError ? true : undefined}
            aria-describedby={addError ? errorId : undefined}
            placeholder="Add a language, e.g. Hebrew or עברית…"
            onChange={(e) => {
              setDraft(e.target.value);
              setAddError(null);
            }}
            className="flex-1 min-w-0 h-8 rounded-lg bg-dark-surface border border-white/[0.08] px-3 text-[13px] text-zinc-100 placeholder:text-zinc-400 outline-none hover:border-white/[0.16] focus-visible:border-accent/60 focus-visible:ring-2 focus-visible:ring-accent/25 transition-colors aria-[invalid]:border-red-400/50"
          />
          <datalist id={listId}>
            {all
              .filter((l) => !languages.includes(l.code))
              .map((l) => {
                const native = nativeName(l.code);
                return <option key={l.code} value={l.name} label={native && native !== l.name ? native : undefined} />;
              })}
          </datalist>
          <button
            type="submit"
            disabled={!draft.trim()}
            className={`h-8 shrink-0 flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-white/[0.08] text-zinc-200 hover:bg-white/[0.06] hover:border-white/[0.16] transition-colors disabled:opacity-40 disabled:pointer-events-none ${FOCUS_RING}`}
          >
            <IconPlus className="w-4 h-4" />
            Add
          </button>
        </form>
        {addError && (
          <p id={errorId} role="alert" className="mt-2 text-xs text-red-300">
            {addError}
          </p>
        )}
      </div>
  );
}

/** Settings → Speech: the languages you speak, and how each dictation's language is chosen. */
export function LanguageSettings({ settings, onUpdate }: LanguageSettingsProps) {
  const languages = settings.languages?.length ? settings.languages : [settings.language || "en"];
  const mode: LanguageMode = languages.length > 1 ? settings.languageMode ?? "fixed" : "fixed";
  const cloud = settings.sttEngine === "cloud";
  const plan = deepgramPlan(languages, mode);
  const cloudNote = cloud ? plan.note : undefined;
  const description = modeDescription(mode, languages, cloud, plan.language === "multi");
  const main = languageName(languages[0]);

  return (
    <section className="space-y-6">
      <MyLanguages settings={settings} onUpdate={onUpdate} />

      {languages.length > 1 ? (
        <Field
          label="For each dictation, use"
          reserveLines={2}
          description={
            <>
              {description}
              {cloudNote && <span className={`block text-amber-200/90 ${description ? "mt-1.5" : ""}`}>{cloudNote}</span>}
            </>
          }
        >
          <Segmented<LanguageMode>
            label="For each dictation, use"
            value={mode}
            onChange={(m) => onUpdate("languageMode", m)}
            options={[
              { value: "fixed", label: `Always ${main}` },
              { value: "detect", label: "Spoken language" },
              { value: "keyboard", label: "Keyboard language" },
            ]}
          />
        </Field>
      ) : (
        cloudNote && <p className="text-xs text-amber-200/90">{cloudNote}</p>
      )}
    </section>
  );
}

/**
 * A Whisper model for each of my languages ("" = the main model). Models that
 * aren't downloaded yet are offered too; choosing one downloads it.
 */
export function ModelPerLanguage({
  settings,
  onUpdate,
}: {
  settings: AppSettings;
  onUpdate: LanguageSettingsProps["onUpdate"];
}) {
  const languages = settings.languages?.length ? settings.languages : [settings.language || "en"];
  const [models, setModels] = useState<WhisperModelInfo[]>([]);
  const [downloading, setDownloading] = useState<{ id: string; percent: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const refresh = () => listWhisperModels().then(setModels).catch(() => {});
    refresh();
    const unlistenDone = listen("whisper-download-complete", () => {
      setDownloading(null);
      refresh();
    });
    const unlistenProgress = listen<WhisperDownloadProgress>("whisper-download-progress", (e) => {
      const { downloaded, total } = e.payload;
      setDownloading((d) => (d && total > 0 ? { ...d, percent: Math.floor((downloaded / total) * 100) } : d));
    });
    return () => {
      unlistenDone.then((fn) => fn());
      unlistenProgress.then((fn) => fn());
    };
  }, []);

  if (languages.length < 2) return null;

  const mapping = settings.modelByLanguage ?? {};
  const listed = modelsForLanguages(models, languages, Object.values(mapping));
  const downloaded = listed.filter((m) => m.downloaded);
  const notDownloaded = listed.filter((m) => !m.downloaded);
  const main = models.find((m) => m.id === settings.whisperModel)?.name ?? settings.whisperModel;

  const set = async (lang: string, model: string) => {
    setError(null);
    const next = { ...mapping };
    if (model) next[lang] = model;
    else delete next[lang];
    onUpdate("modelByLanguage", next);
    const info = models.find((m) => m.id === model);
    if (info && !info.downloaded && !downloading) {
      setDownloading({ id: model, percent: null });
      try {
        await downloadWhisperModel(model);
      } catch (e) {
        setDownloading(null);
        setError(`Couldn't download ${info.name}: ${e}`);
      }
    }
  };

  return (
    <div>
      <p className="text-sm font-medium text-zinc-100">Model per language</p>
      <p className="text-xs leading-relaxed text-zinc-400 mt-1">
        {languages.includes("he")
          ? "Use a model made for one language, like Hebrew Turbo for Hebrew."
          : "Use a different model for one of your languages."}{" "}
        Switching to it can take a moment the first time.
      </p>
      <div className="mt-3 rounded-xl border border-white/[0.08] bg-dark-surface divide-y divide-white/[0.06]">
        {languages.map((lang) => {
          const chosen = mapping[lang] ?? "";
          const chosenInfo = models.find((m) => m.id === chosen);
          const isDownloading = downloading?.id === chosen && chosen !== "";
          const missing = chosen && models.length > 0 && !chosenInfo?.downloaded && !isDownloading;
          return (
            <div key={lang} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="text-[13px] text-zinc-100">{languageName(lang)}</span>
              <div className="flex flex-col items-end gap-1">
                <select
                  aria-label={`Model for ${languageName(lang)}`}
                  value={chosen}
                  disabled={downloading !== null}
                  onChange={(e) => set(lang, e.target.value)}
                  className="h-8 px-2 rounded-md border border-white/[0.08] bg-dark-base text-xs text-zinc-100 outline-none hover:border-white/[0.16] focus-visible:border-accent/60 cursor-pointer disabled:opacity-60"
                >
                  <option value="">Main model ({main})</option>
                  <optgroup label="Downloaded">
                    {downloaded
                      .filter((m) => m.id !== settings.whisperModel)
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                  </optgroup>
                  {notDownloaded.length > 0 && (
                    <optgroup label="Download and use">
                      {notDownloaded.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({m.size_label.replace("~", "")})
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                {isDownloading && (
                  <span className="text-[11px] text-zinc-300 tabular-nums" aria-live="polite">
                    Downloading {chosenInfo?.name}… {downloading?.percent !== null ? `${downloading?.percent}%` : ""}
                  </span>
                )}
                {missing && (
                  <span role="alert" className="text-[11px] text-amber-200/90">
                    {chosenInfo?.name ?? chosen} isn't downloaded; using the main model
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
