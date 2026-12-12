import { useCallback, useEffect, useId, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronRight,
  IconCloud,
  IconDeviceLaptop,
  IconLoader2,
  IconLock,
  IconRefresh,
  IconServer,
  IconWorld,
} from "@tabler/icons-react";
import type { AiMode, AiPreset, AiProvider, AppSettings } from "../../stores/appStore";
import { TARGET_LANGUAGES, WRITING_STYLES } from "../../lib/translation";
import { languageName } from "../../lib/languages";
import {
  PRESETS,
  buildMessages,
  chat,
  checkOutput,
  cleanOutput,
  enhanceOptions,
  isLocalUrl,
  keyFor,
  providerHost,
  providerProblem,
  temperatureFor,
} from "../../lib/enhance";
import { ApiKeyInput } from "./ApiKeyInput";
import { Field, Segmented, Select, Toggle } from "./PreferencesForm";
import { TransformHotkey } from "./PasteHotkeys";

const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70 focus-visible:ring-inset";
const BUTTON = `h-9 shrink-0 flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-white/[0.08] text-zinc-200 hover:bg-white/[0.06] hover:border-white/[0.16] transition-colors disabled:opacity-40 disabled:pointer-events-none ${FOCUS_RING}`;
const INPUT =
  "w-full min-w-0 h-9 rounded-lg bg-dark-surface border border-white/[0.08] px-3 text-sm text-zinc-100 placeholder:text-zinc-400 outline-none hover:border-white/[0.16] focus-visible:border-accent/60 focus-visible:ring-2 focus-visible:ring-accent/25 transition-colors";
const LINK =
  "text-accent-light underline underline-offset-2 decoration-accent-light/40 hover:decoration-accent-light cursor-pointer";
const HELP = "text-xs leading-relaxed text-zinc-400";

/** Ids of the fields the setup status line can jump to. */
const FIELD_IDS = { key: "ai-key", model: "ai-model", address: "ai-address" } as const;

const MODE_OPTIONS: { value: AiMode; label: string }[] = [
  { value: "literal", label: "Off" },
  { value: "light", label: "Light" },
  { value: "rewrite", label: "Rewrite" },
];

function modeDescription(mode: AiMode, translating: boolean): string {
  if (mode === "literal") {
    return translating
      ? "Your words aren't cleaned up, only translated."
      : "Exactly what you said, with your Dictionary replacements. Nothing is sent to an AI.";
  }
  if (mode === "light") {
    return translating
      ? "Fixes punctuation and removes filler words like “um”, then translates."
      : "Fixes punctuation and capitals, and removes filler words like “um” and false starts. Keeps your words.";
  }
  return translating
    ? "Rewrites what you said as clear written text, then translates it."
    : "Rewrites what you said as clear written text, in the style you pick, in the language you spoke.";
}

type Where = "openai" | "local" | "custom";
const whereOf = (preset: AiPreset): Where => (preset === "ollama" || preset === "lmstudio" ? "local" : preset);

const WHERE_OPTIONS: { value: Where; title: string; detail: string; icon: React.ReactNode }[] = [
  {
    value: "openai",
    title: "OpenAI, in the cloud",
    detail: "Works well in most languages. Needs an OpenAI API key; each dictation uses a little credit.",
    icon: <IconCloud className="w-4 h-4" />,
  },
  {
    value: "local",
    title: "On this computer",
    detail: "Free and private: your text never leaves the computer. Needs Ollama or LM Studio running.",
    icon: <IconDeviceLaptop className="w-[18px] h-[18px]" />,
  },
  {
    value: "custom",
    title: "Another service",
    detail: "OpenRouter, Groq, or your own server: anything that works like OpenAI's API.",
    icon: <IconServer className="w-4 h-4" />,
  },
];

/** A dictation-like sample with fillers, in the user's main language when we have one. */
const SAMPLES: Record<string, string> = {
  en: "um so this is is a quick test of the uh cleanup",
  he: "אממ אז זאת בעצם בדיקה קטנה של של הניקוי",
};

/** What's missing, as one sentence for the status line. */
function setupMessage(provider: AiProvider, problem: string): { text: string; field: keyof typeof FIELD_IDS } {
  if (problem.startsWith("Add your API key")) {
    return { text: provider.preset === "openai" ? "Add your OpenAI API key." : "Add the API key.", field: "key" };
  }
  if (problem.startsWith("Choose a model")) {
    return { text: whereOf(provider.preset) === "local" ? "Choose a model." : "Enter the model name.", field: "model" };
  }
  return { text: problem, field: "address" };
}

interface AiTabProps {
  settings: AppSettings;
  onUpdate: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
}

/** Settings → AI: cleanup, translation, and where the AI runs. */
export function AiTab({ settings, onUpdate }: AiTabProps) {
  const mode = settings.aiMode ?? "literal";
  const provider = settings.aiProvider;
  const translating = settings.translationEnabled;
  // Changing selected text uses the provider too
  const usesAi = mode !== "literal" || translating || !!settings.transformHotkey;
  const showStyle = mode === "rewrite" || translating;
  const [keyStatus, setKeyStatus] = useState<"works" | "refused" | undefined>(undefined);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // The user's languages first in "Into", then the rest
  const mine = settings.languages ?? [];
  const targetOptions = [
    ...mine.map((code) => ({ value: code, label: languageName(code), group: "My languages" })),
    ...TARGET_LANGUAGES.filter((l) => !mine.includes(l.value)).map((l) => ({ value: l.value, label: l.label, group: "Other languages" })),
  ];

  const problem = providerProblem(provider);
  const goTo = (field: keyof typeof FIELD_IDS) => {
    if (field === "address" || (field === "model" && provider.preset === "openai")) setAdvancedOpen(true);
    // After the Advanced section has rendered
    requestAnimationFrame(() => {
      const el = document.getElementById(FIELD_IDS[field]);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      el?.focus({ preventScroll: true });
    });
  };

  return (
    <div>
      <section className="space-y-6">
        <Field label="Clean up my dictation" description={modeDescription(mode, translating)} reserveLines={2}>
          <Segmented label="Clean up my dictation" value={mode} onChange={(v) => onUpdate("aiMode", v)} options={MODE_OPTIONS} />
        </Field>

        <div className="space-y-4">
          <Toggle
            checked={translating}
            onChange={(v) => onUpdate("translationEnabled", v)}
            label="Translate"
            description="Write the result in another language, whatever language you spoke."
          />
          {translating && (
            <Select label="Translate into" value={settings.targetLanguage} onChange={(v) => onUpdate("targetLanguage", v)} options={targetOptions} />
          )}
        </div>

        {showStyle && (
          <div className="space-y-4">
            <Select
              label={mode === "rewrite" ? "Writing style" : "Style of the translation"}
              value={settings.writingStyle || "none"}
              onChange={(v) => onUpdate("writingStyle", v)}
              options={WRITING_STYLES.map((s) => ({ value: s.value, label: s.label }))}
            />
            {settings.writingStyle === "custom" && (
              <CustomStyleInput value={settings.customStylePrompt || ""} onChange={(v) => onUpdate("customStylePrompt", v)} />
            )}
          </div>
        )}

        {usesAi && <SetupStatus provider={provider} problem={problem} keyStatus={keyStatus} onGoTo={goTo} />}
      </section>

      <hr className="my-7 border-0 h-px bg-white/[0.06]" />

      <section>
        <p className="text-sm font-medium text-zinc-100">Change selected text by voice</p>
        <p className={`${HELP} mt-1 mb-3`}>Tell the AI how to change text you've selected: shorten it, translate it, fix it, change its tone.</p>
        <TransformHotkey settings={settings} onUpdate={onUpdate} />
      </section>

      <hr className="my-7 border-0 h-px bg-white/[0.06]" />

      {usesAi ? (
        <ProviderSettings
          provider={provider}
          onChange={(p) => {
            setKeyStatus(undefined);
            onUpdate("aiProvider", p);
          }}
          settings={settings}
          keyStatus={keyStatus}
          onKeyStatus={setKeyStatus}
          advancedOpen={advancedOpen}
          onAdvancedOpen={setAdvancedOpen}
        />
      ) : (
        <p className={HELP}>AI is off. Choose Light or Rewrite, turn on Translate, or set the hotkey above, and you'll set up where it runs here.</p>
      )}
    </div>
  );
}

/** Ready, or what's still missing (with a jump to that field). */
function SetupStatus({
  provider,
  problem,
  keyStatus,
  onGoTo,
}: {
  provider: AiProvider;
  problem: string | null;
  keyStatus?: "works" | "refused";
  onGoTo: (field: keyof typeof FIELD_IDS) => void;
}) {
  if (problem || keyStatus === "refused") {
    const missing = problem ? setupMessage(provider, problem) : { text: "The API key was refused. Check it below.", field: "key" as const };
    return (
      <button
        type="button"
        onClick={() => onGoTo(missing.field)}
        className={`w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg bg-amber-500/[0.07] border border-amber-500/20 text-left hover:bg-amber-500/[0.12] transition-colors ${FOCUS_RING}`}
      >
        <IconAlertTriangle size={15} className="shrink-0 text-amber-400" />
        <span className="flex-1 text-xs leading-relaxed text-amber-100">
          <span className="font-medium">Needs setup:</span> {missing.text} Until then, dictations are pasted without AI.
        </span>
        <IconChevronRight size={15} className="shrink-0 text-amber-300/80" />
      </button>
    );
  }
  const where = provider.preset === "openai" ? "OpenAI" : PRESETS[provider.preset]?.label ?? providerHost(provider.baseUrl);
  return (
    <p role="status" className="flex items-center gap-2 text-xs text-zinc-300">
      <IconCheck size={15} className="shrink-0 text-emerald-400" />
      <span>
        Ready: {provider.preset === "custom" ? providerHost(provider.baseUrl) : where}, {provider.model}
      </span>
    </p>
  );
}

function ProviderSettings({
  provider,
  onChange,
  settings,
  keyStatus,
  onKeyStatus,
  advancedOpen,
  onAdvancedOpen,
}: {
  provider: AiProvider;
  onChange: (p: AiProvider) => void;
  settings: AppSettings;
  keyStatus?: "works" | "refused";
  onKeyStatus: (s: "works" | "refused" | undefined) => void;
  advancedOpen: boolean;
  onAdvancedOpen: (open: boolean) => void;
}) {
  const where = whereOf(provider.preset);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const ready = providerProblem(provider) === null;

  const choosePreset = (p: AiPreset) => {
    if (p === provider.preset) return;
    const next = PRESETS[p];
    setResult(null);
    onChange({
      preset: p,
      baseUrl: next.baseUrl,
      model: next.model,
      // Never hand one service's key to another server (Ollama and LM Studio are sent none)
      apiKey: p === "custom" || provider.preset === "custom" ? "" : provider.apiKey,
    });
  };
  const chooseWhere = (w: Where) => {
    if (w === where) return;
    choosePreset(w === "local" ? "ollama" : w);
  };
  const save = (patch: Partial<AiProvider>) => {
    const next = { ...provider, ...patch };
    if (next.baseUrl !== provider.baseUrl || next.model !== provider.model || next.apiKey !== provider.apiKey) {
      setResult(null);
      onChange(next);
    }
  };

  const check = async () => {
    setChecking(true);
    setResult(null);
    const main = settings.languages?.[0] ?? "en";
    const lang = SAMPLES[main] ? main : "en";
    const sample = SAMPLES[lang];
    const options = enhanceOptions({ ...settings, aiMode: "light", translationEnabled: false }, lang)!;
    const started = performance.now();
    try {
      const reply = cleanOutput(await chat(provider, buildMessages(sample, options), temperatureFor(options)), sample);
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      const rejected = checkOutput(sample, reply, options);
      if (provider.apiKey) onKeyStatus("works");
      setResult(
        rejected
          ? {
              ok: false,
              text: `It answered in ${seconds} s, but Voki wouldn't use the reply (${rejected.replace(/^The AI /, "it ")}): “${reply.slice(0, 120)}”. Try another model.`,
            }
          : { ok: true, text: `Works. Answered in ${seconds} s, tested in ${languageName(lang)}: “${reply}”` },
      );
    } catch (e) {
      const message = String(e);
      if (message.startsWith("The API key was refused")) onKeyStatus("refused");
      setResult({ ok: false, text: message });
    } finally {
      setChecking(false);
    }
  };

  const host = providerHost(provider.baseUrl);
  const local = isLocalUrl(provider.baseUrl);

  return (
    <section className="space-y-6">
      <div>
        <p id="ai-where-label" className="text-sm font-medium text-zinc-100">
          Where the AI runs
        </p>
        <div role="radiogroup" aria-labelledby="ai-where-label" className="mt-2 space-y-2">
          {WHERE_OPTIONS.map((o) => {
            const selected = where === o.value;
            return (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => chooseWhere(o.value)}
                onKeyDown={(e) => {
                  const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
                  if (!step) return;
                  e.preventDefault();
                  const i = WHERE_OPTIONS.findIndex((w) => w.value === o.value);
                  const next = WHERE_OPTIONS[(i + step + WHERE_OPTIONS.length) % WHERE_OPTIONS.length];
                  chooseWhere(next.value);
                  requestAnimationFrame(() => (document.querySelector(`[data-where="${next.value}"]`) as HTMLElement | null)?.focus());
                }}
                data-where={o.value}
                className={`w-full flex items-start gap-3 px-4 py-3 rounded-xl border text-left transition-colors ${FOCUS_RING} ${
                  selected ? "border-accent/50 bg-accent/[0.1]" : "border-white/[0.08] bg-dark-surface hover:border-white/[0.16]"
                }`}
              >
                <span
                  className={`mt-0.5 w-4 h-4 shrink-0 rounded-full border-2 flex items-center justify-center transition-colors ${
                    selected ? "border-accent-light" : "border-zinc-600"
                  }`}
                >
                  {selected && <span className="w-1.5 h-1.5 rounded-full bg-accent-light" />}
                </span>
                <span className="min-w-0">
                  <span className={`flex items-center gap-2 text-[13px] font-medium ${selected ? "text-white" : "text-zinc-200"}`}>
                    <span className={selected ? "text-accent-light" : "text-zinc-500"}>{o.icon}</span>
                    {o.title}
                  </span>
                  <span className="block text-xs leading-relaxed text-zinc-400 mt-0.5">{o.detail}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {where === "openai" && (
        <>
          <div>
            <ApiKeyInput
              id={FIELD_IDS.key}
              value={provider.apiKey}
              onChange={(apiKey) => {
                onKeyStatus(undefined);
                save({ apiKey });
              }}
              status={keyStatus}
              label="OpenAI API key"
              placeholder="sk-…"
              helpText={
                <>
                  The only thing you need to enter: it lets Voki use your OpenAI account, which pays for each
                  dictation. Create a key at{" "}
                  <a
                    href="#"
                    onClick={(e) => {
                      e.preventDefault();
                      openUrl("https://platform.openai.com/api-keys");
                    }}
                    className={LINK}
                  >
                    platform.openai.com
                  </a>
                  , paste it here, then press Check it works.
                </>
              }
            />
          </div>
          <Advanced open={advancedOpen} onOpen={onAdvancedOpen} summary={`Model: ${provider.model || "not set"} · Server: api.openai.com`}>
            <TextField
              id={FIELD_IDS.model}
              label="Model"
              help="Change it only if you want a different OpenAI model."
              value={provider.model}
              placeholder="gpt-4o-mini"
              onSave={(model) => save({ model })}
            />
          </Advanced>
        </>
      )}

      {where === "local" && (
        <>
          <Field label="App" description="The program that runs the AI model on this computer.">
            <Segmented<AiPreset>
              label="App"
              value={provider.preset}
              onChange={choosePreset}
              options={[
                { value: "ollama", label: "Ollama" },
                { value: "lmstudio", label: "LM Studio" },
              ]}
            />
          </Field>
          <LocalModelPicker provider={provider} onSave={(model) => save({ model })} />
          <Advanced open={advancedOpen} onOpen={onAdvancedOpen} summary={`Server: ${host ?? "not set"}`}>
            <TextField
              id={FIELD_IDS.address}
              label="Server address"
              help={`The usual address for ${PRESETS[provider.preset].label}. Change it only if it runs on another port or computer.`}
              value={provider.baseUrl}
              placeholder={PRESETS[provider.preset].baseUrl}
              onSave={(baseUrl) => save({ baseUrl })}
            />
          </Advanced>
        </>
      )}

      {where === "custom" && (
        <>
          <TextField
            id={FIELD_IDS.address}
            label="Server address"
            help="The address your service gives you, usually ending in /v1."
            value={provider.baseUrl}
            placeholder="https://openrouter.ai/api/v1"
            onSave={(baseUrl) => save({ baseUrl })}
          />
          <TextField
            id={FIELD_IDS.model}
            label="Model name"
            help="Exactly as the service names it."
            value={provider.model}
            placeholder="e.g. openai/gpt-4o-mini"
            onSave={(model) => save({ model })}
          />
          <ApiKeyInput
            id={FIELD_IDS.key}
            value={provider.apiKey}
            onChange={(apiKey) => {
              onKeyStatus(undefined);
              save({ apiKey });
            }}
            status={keyStatus}
            label="API key (if the service asks for one)"
            placeholder=""
            helpText={null}
          />
        </>
      )}

      <div>
        <div className="flex items-center gap-3">
          <button type="button" onClick={check} disabled={checking || !ready} className={BUTTON}>
            {checking && <IconLoader2 className="w-4 h-4 animate-spin" />}
            {checking ? "Checking…" : "Check it works"}
          </button>
          {!ready && <span className={HELP}>Finish the setup above first.</span>}
          {ready && !result && !checking && <span className={HELP}>Cleans up a short sample sentence.</span>}
        </div>
        {result && (
          <p
            role={result.ok ? "status" : "alert"}
            dir="auto"
            className={`mt-3 flex items-start gap-2 text-xs leading-relaxed [unicode-bidi:plaintext] ${result.ok ? "text-emerald-200" : "text-red-300"}`}
          >
            {result.ok ? (
              <IconCheck size={14} className="shrink-0 mt-0.5 text-emerald-400" />
            ) : (
              <IconAlertTriangle size={14} className="shrink-0 mt-0.5 text-red-400" />
            )}
            <span className="break-words min-w-0">{result.text}</span>
          </p>
        )}
      </div>

      {host && (
        <p className="flex items-start gap-2.5 text-xs leading-relaxed text-zinc-300">
          {local ? (
            <IconLock size={15} className="shrink-0 mt-0.5 text-emerald-400" />
          ) : (
            <IconWorld size={15} className="shrink-0 mt-0.5 text-amber-400" />
          )}
          <span>
            {local ? (
              "Runs on this computer: your dictations never leave it."
            ) : (
              <>
                The text of each dictation (never the audio) is sent to <span className="text-zinc-100 font-medium">{host}</span>.
              </>
            )}
          </span>
        </p>
      )}
    </section>
  );
}

/** A collapsed section for settings most people never change. */
function Advanced({
  open,
  onOpen,
  summary,
  children,
}: {
  open: boolean;
  onOpen: (open: boolean) => void;
  summary: string;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onOpen(!open)}
        className={`flex items-center gap-1.5 rounded text-xs text-zinc-400 hover:text-zinc-100 transition-colors ${FOCUS_RING}`}
      >
        <IconChevronRight size={14} className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />
        <span className="font-medium text-zinc-300">Advanced</span>
        {!open && <span className="text-zinc-400">· {summary}</span>}
      </button>
      {open && (
        <div id={id} className="mt-3 ps-5">
          {children}
        </div>
      )}
    </div>
  );
}

/** A text setting saved when it loses focus or on Enter. */
function TextField({
  id,
  label,
  help,
  value,
  placeholder,
  onSave,
}: {
  id: string;
  label: string;
  help?: string;
  value: string;
  placeholder?: string;
  onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const helpId = `${id}-help`;
  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium text-zinc-100 block">
        {label}
      </label>
      <input
        id={id}
        value={draft}
        spellCheck={false}
        placeholder={placeholder}
        aria-describedby={help ? helpId : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => onSave(draft.trim())}
        onKeyDown={(e) => e.key === "Enter" && onSave(draft.trim())}
        className={`${INPUT} mt-2`}
      />
      {help && (
        <p id={helpId} className={`${HELP} mt-2`}>
          {help}
        </p>
      )}
    </div>
  );
}

/** The models the local app has, loaded when it's chosen; typing a name is the fallback. */
function LocalModelPicker({ provider, onSave }: { provider: AiProvider; onSave: (model: string) => void }) {
  const app = PRESETS[provider.preset].label;
  const [state, setState] = useState<{ loading: boolean; models: string[] | null; error: string | null }>({
    loading: true,
    models: null,
    error: null,
  });

  const load = useCallback(async () => {
    setState({ loading: true, models: null, error: null });
    try {
      const models = await invoke<string[]>("llm_models", { baseUrl: provider.baseUrl, apiKey: keyFor(provider) });
      setState({ loading: false, models, error: null });
    } catch (e) {
      setState({ loading: false, models: null, error: String(e) });
    }
  }, [provider.baseUrl, provider.preset]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    load();
  }, [load]);

  const refresh = (
    <button type="button" onClick={load} disabled={state.loading} className={BUTTON} aria-label="Look for models again">
      <IconRefresh className={`w-4 h-4 ${state.loading ? "animate-spin" : ""}`} />
      Refresh
    </button>
  );

  let body: React.ReactNode;
  if (state.loading) {
    body = <p className={`${HELP} h-9 flex items-center`}>Looking for {app}…</p>;
  } else if (state.error) {
    body = (
      <div className="flex items-center gap-3">
        <p role="alert" className="flex-1 text-xs leading-relaxed text-red-300">
          Couldn't reach {app}. Start it, then press Refresh.
          <span className="block text-zinc-400">{state.error}</span>
        </p>
        {refresh}
      </div>
    );
  } else if (state.models && state.models.length === 0) {
    body = (
      <div className="flex items-center gap-3">
        <p className="flex-1 text-xs leading-relaxed text-zinc-300">
          {app} is running but has no models yet.{" "}
          {provider.preset === "ollama" ? (
            <>
              In a terminal, run <code className="text-zinc-100">ollama pull gemma3</code>, then press Refresh.
            </>
          ) : (
            "Download one in LM Studio, then press Refresh."
          )}
        </p>
        {refresh}
      </div>
    );
  } else {
    const models = state.models ?? [];
    const options = provider.model && !models.includes(provider.model) ? [provider.model, ...models] : models;
    body = (
      <div className="flex items-center gap-2">
        <select
          id={FIELD_IDS.model}
          value={provider.model}
          onChange={(e) => onSave(e.target.value)}
          aria-label="Model"
          className={`${INPUT} cursor-pointer`}
        >
          {!provider.model && <option value="">Choose a model…</option>}
          {options.map((m) => (
            <option key={m} value={m}>
              {m}
              {!models.includes(m) ? " (not found)" : ""}
            </option>
          ))}
        </select>
        {refresh}
      </div>
    );
  }

  return (
    <div>
      <p className="text-sm font-medium text-zinc-100">Model</p>
      <p className={`${HELP} mt-1`}>Small models are fast but often weak outside English. Check it works in your language below.</p>
      <div className="mt-2">{body}</div>
    </div>
  );
}

function CustomStyleInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium text-zinc-100 block">
        Your style instructions
      </label>
      <textarea
        id={id}
        value={value}
        dir="auto"
        onChange={(e) => onChange(e.target.value)}
        placeholder="e.g. Use bullet points and keep it under 50 words"
        rows={3}
        className="mt-2 w-full rounded-lg bg-dark-surface border border-white/[0.08] px-3 py-2.5 text-sm leading-relaxed text-zinc-100 placeholder:text-zinc-400 resize-none outline-none hover:border-white/[0.16] focus-visible:border-accent/60 focus-visible:ring-2 focus-visible:ring-accent/25 transition-colors"
      />
    </div>
  );
}
