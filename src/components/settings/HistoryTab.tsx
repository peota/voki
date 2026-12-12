import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { IconCheck, IconChevronDown, IconCopy, IconLoader2, IconRefresh, IconSearch, IconTrash } from "@tabler/icons-react";
import type { AppSettings, HistoryRetention } from "../../stores/appStore";
import { defaultRetryModel, type HistoryEntry } from "../../lib/history";
import { listWhisperModels, type WhisperModelInfo } from "../../lib/stt";
import { languageName } from "../../lib/languages";
import { postProcess } from "../../lib/pipeline";
import { isTerminal, ruleFor, settingsForApp } from "../../lib/profiles";
import { normalizeVocabulary } from "../../lib/vocabulary";
import { log } from "../../lib/logger";
import { Select } from "./PreferencesForm";

const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70 focus-visible:ring-inset";
const BUTTON = `h-8 shrink-0 flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-white/[0.08] text-zinc-200 hover:bg-white/[0.06] hover:border-white/[0.16] transition-colors disabled:opacity-40 disabled:pointer-events-none ${FOCUS_RING}`;
const ICON_BUTTON = `w-8 h-8 shrink-0 flex items-center justify-center rounded-md text-zinc-500 hover:text-zinc-100 hover:bg-white/[0.06] transition-colors disabled:opacity-30 disabled:pointer-events-none ${FOCUS_RING}`;
const SMALL_SELECT =
  "h-8 px-2 rounded-md border border-white/[0.08] bg-dark-base text-xs text-zinc-100 outline-none hover:border-white/[0.16] focus-visible:border-accent/60 cursor-pointer";

const RETENTION_OPTIONS: { value: HistoryRetention; label: string }[] = [
  { value: "never", label: "Never (this session only)" },
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "forever", label: "Forever" },
];

/** How long a deleted dictation can be brought back. */
const UNDO_MS = 5000;

interface HistoryTabProps {
  settings: AppSettings;
  onUpdate: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
}

/** Settings → History: recent dictations to copy, transcribe again or delete. */
export function HistoryTab({ settings, onUpdate }: HistoryTabProps) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [models, setModels] = useState<WhisperModelInfo[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [query, setQuery] = useState("");
  // A deleted dictation stays restorable for UNDO_MS before it is really deleted
  const [deleted, setDeleted] = useState<HistoryEntry | null>(null);
  const deleteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deletedRef = useRef<HistoryEntry | null>(null);

  const refresh = useCallback(() => {
    invoke<HistoryEntry[]>("history_list")
      .then(setEntries)
      .catch((e) => log.warn("History", "Couldn't load history:", e));
  }, []);

  useEffect(() => {
    refresh();
    listWhisperModels().then(setModels).catch(() => {});
    const unlisten = listen("history-changed", refresh);
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [refresh]);

  const commitDelete = useCallback(() => {
    if (deleteTimer.current) clearTimeout(deleteTimer.current);
    deleteTimer.current = null;
    const entry = deletedRef.current;
    deletedRef.current = null;
    setDeleted(null);
    if (entry) invoke("history_delete", { id: entry.id }).catch((e) => log.warn("History", "Delete failed:", e));
  }, []);

  // Leaving the tab finishes a pending delete
  useEffect(() => commitDelete, [commitDelete]);

  const remove = (entry: HistoryEntry) => {
    commitDelete(); // one undo at a time
    deletedRef.current = entry;
    setDeleted(entry);
    deleteTimer.current = setTimeout(commitDelete, UNDO_MS);
  };
  const undo = () => {
    if (deleteTimer.current) clearTimeout(deleteTimer.current);
    deleteTimer.current = null;
    deletedRef.current = null;
    setDeleted(null);
  };

  const retention = settings.historyRetention ?? "7d";
  const visible = (entries ?? []).filter((e) => e.id !== deleted?.id);
  const q = query.trim().toLocaleLowerCase();
  const matches = q
    ? visible.filter((e) => [e.text, e.original, e.raw].some((t) => t?.toLocaleLowerCase().includes(q)))
    : visible;

  return (
    <div>
      <section>
        <div className="flex items-center justify-between gap-4 mb-3">
          <p className="text-sm font-medium text-zinc-100">Recent dictations</p>
          {visible.length > 0 &&
            (confirmClear ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-zinc-300">Delete all {visible.length}?</span>
                <button
                  type="button"
                  onClick={async () => {
                    commitDelete();
                    await invoke("history_clear").catch((e) => log.warn("History", "Clear failed:", e));
                    setConfirmClear(false);
                  }}
                  className={`${BUTTON} text-red-300 border-red-500/30 hover:bg-red-500/[0.1] hover:border-red-500/50`}
                >
                  Delete all
                </button>
                <button type="button" onClick={() => setConfirmClear(false)} className={BUTTON}>
                  Cancel
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => setConfirmClear(true)} className={BUTTON}>
                <IconTrash className="w-4 h-4" />
                Clear history
              </button>
            ))}
        </div>

        {visible.length > 3 && (
          <div className="relative mb-3">
            <IconSearch className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500 pointer-events-none" />
            <input
              type="search"
              value={query}
              dir="auto"
              aria-label="Search dictations"
              placeholder="Search dictations…"
              onChange={(e) => setQuery(e.target.value)}
              className="w-full h-9 rounded-lg bg-dark-surface border border-white/[0.08] ps-9 pe-3 text-[13px] text-zinc-100 placeholder:text-zinc-400 outline-none hover:border-white/[0.16] focus-visible:border-accent/60 focus-visible:ring-2 focus-visible:ring-accent/25 transition-colors"
            />
          </div>
        )}

        {deleted && (
          <div role="status" className="mb-3 flex items-center justify-between gap-3 px-3.5 py-2 rounded-lg bg-white/[0.04] border border-white/[0.08]">
            <span className="text-xs text-zinc-300">Dictation deleted.</span>
            <button type="button" onClick={undo} className={`text-xs font-medium text-accent-light hover:text-white rounded px-1 ${FOCUS_RING}`}>
              Undo
            </button>
          </div>
        )}

        {entries === null ? null : visible.length === 0 ? (
          <p className="text-xs text-zinc-400 rounded-xl border border-dashed border-white/[0.08] px-4 py-6 text-center">
            No dictations yet. They'll show up here.
          </p>
        ) : matches.length === 0 ? (
          <p className="text-xs text-zinc-400 px-1 py-4">No dictation contains “{query.trim()}”.</p>
        ) : (
          <ul className="rounded-xl border border-white/[0.08] bg-dark-surface divide-y divide-white/[0.06]">
            {matches.map((entry) => (
              <HistoryRow key={entry.id} entry={entry} models={models} settings={settings} onDelete={() => remove(entry)} />
            ))}
          </ul>
        )}
      </section>

      <hr className="my-7 border-0 h-px bg-white/[0.06]" />

      <Select
        label="Keep history for"
        description={
          retention === "never"
            ? "Nothing is saved to disk. Your dictations stay here until you quit Voki."
            : "Saved only on this computer. Voki also keeps the recordings of your last 5 dictations until you quit, so you can transcribe them again."
        }
        value={retention}
        onChange={(v) => onUpdate("historyRetention", v as HistoryRetention)}
        options={RETENTION_OPTIONS}
      />
    </div>
  );
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function Badge({ children, title }: { children: React.ReactNode; title?: string }) {
  return (
    <span title={title} className="px-1.5 py-px rounded bg-white/[0.06] text-[11px] text-zinc-300">
      {children}
    </span>
  );
}

function HistoryRow({
  entry,
  models,
  settings,
  onDelete,
}: {
  entry: HistoryEntry;
  models: WhisperModelInfo[];
  settings: AppSettings;
  onDelete: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const [copied, setCopied] = useState(false);
  const [retryOpen, setRetryOpen] = useState(false);
  const [retryModel, setRetryModel] = useState<string | null>(null);
  const [retryLanguage, setRetryLanguage] = useState(entry.language);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSpoken, setShowSpoken] = useState(false);
  const textRef = useRef<HTMLButtonElement>(null);

  // Older entries and dictations without AI: what was spoken is what was delivered
  const spoken = entry.original || entry.text;
  const hasAi = spoken !== entry.text;
  const shown = hasAi && showSpoken ? spoken : entry.text;

  // "Show more" only when the two-line preview cuts the text off
  useLayoutEffect(() => {
    const el = textRef.current;
    if (el && !expanded) setClamped(el.scrollHeight > el.clientHeight + 1);
  }, [shown, expanded]);

  const downloaded = models.filter((m) => m.downloaded);
  const modelName = models.find((m) => m.id === entry.model)?.name ?? entry.model;
  const engineBadge = entry.engine === "local" ? modelName ?? "Local" : "Cloud";
  const engineTitle =
    entry.engine === "local" ? `Transcribed on this computer${modelName ? ` with the ${modelName} model` : ""}` : "Transcribed in the cloud (Deepgram)";
  const target = entry.translated ? entry.targetLanguage ?? null : null;
  const aiTitle = entry.translated
    ? `Translated${target ? ` into ${languageName(target)}` : ""}${entry.enhanced ? ` and ${entry.enhanced === "light" ? "cleaned up" : "rewritten"}` : ""}`
    : entry.enhanced === "rewrite"
      ? "Rewritten by AI"
      : "Cleaned up by AI";

  const copy = async () => {
    try {
      await invoke("insert_text", { text: shown, autoPaste: false, restoreClipboard: false, restoreMs: null });
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch (e) {
      setError(`Couldn't copy: ${e}`);
    }
  };

  const openRetry = () => {
    setError(null);
    setRetryModel((m) => m ?? defaultRetryModel(models, entry.model, entry.language));
    setRetryOpen((o) => !o);
  };

  const retry = async () => {
    if (!retryModel) return;
    setRetrying(true);
    setError(null);
    try {
      const { text: raw, language } = await invoke<{ text: string; language: string }>("history_retry", {
        id: entry.id,
        model: retryModel,
        language: retryLanguage,
        vocabulary: normalizeVocabulary(settings.vocabulary ?? []),
      });
      if (!raw.trim()) {
        setError("No speech found with that model.");
        return;
      }
      // The same steps as a live dictation: rules, then AI cleanup and translation
      const app = entry.appId ? { id: entry.appId, name: entry.app ?? entry.appId } : null;
      const out = await postProcess(raw, settingsForApp(settings, app), { language, terminal: isTerminal(entry.appId) });
      await invoke("history_update", {
        id: entry.id,
        update: {
          text: out.text || raw,
          raw,
          original: out.original || raw,
          enhanced: out.enhanced,
          model: retryModel,
          language,
          translated: out.translated,
          targetLanguage: out.translatedTo,
          note: out.aiError ? `AI didn't work: ${out.aiError}` : out.aiSkipped ? "AI isn't set up" : null,
        },
      });
      setRetryOpen(false);
      setExpanded(true);
      setShowSpoken(false);
      if (out.aiError) setError(`${out.aiError}. Kept the text as you said it.`);
      else if (out.aiSkipped) setError("AI isn't set up (Settings → AI), so this is the text as you said it.");
      // The retry model replaced the dictation model in memory: load that one back
      if (settings.sttEngine === "local" && retryModel !== settings.whisperModel) {
        invoke("whisper_warm_up", { model: settings.whisperModel || "small" }).catch(() => {});
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setRetrying(false);
    }
  };

  const transform = entry.kind === "transform";
  const hasRule = !!ruleFor(settings.appRules, entry.appId);
  const canRetry = entry.hasAudio && downloaded.length > 0 && !transform;

  return (
    <li className="px-4 py-3">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          {/* Time · app · language, then the model, quietly */}
          <div className="flex items-center flex-wrap gap-1.5 mb-1">
            <span className="text-[11px] text-zinc-400 tabular-nums mr-1">{formatTime(entry.createdAt)}</span>
            {entry.app && (
              <Badge title={hasRule ? `Your rule for ${entry.app} was used` : `Dictated into ${entry.app}`}>{entry.app}</Badge>
            )}
            {/* A change's model and language are the instruction's, not the text's */}
            {!transform && (
              <>
                <Badge title={target ? `Spoken in ${languageName(entry.language)}, translated into ${languageName(target)}` : `Spoken in ${languageName(entry.language)}`}>
                  {entry.language.toUpperCase()}
                  {target && ` → ${target.toUpperCase()}`}
                </Badge>
                <span title={engineTitle} className="text-[11px] text-zinc-400">
                  {engineBadge}
                </span>
              </>
            )}
          </div>
          {transform && (
            <p dir="auto" className="mb-1 text-[11px] text-zinc-400 [unicode-bidi:plaintext]">
              Changed selection: “{entry.raw}”
            </p>
          )}
          {entry.note && (
            <p dir="auto" className="mb-1 text-[11px] text-amber-200/90 [unicode-bidi:plaintext]">
              {entry.note}
            </p>
          )}
          <button
            ref={textRef}
            type="button"
            dir="auto"
            onClick={() => setExpanded((e) => !e)}
            aria-expanded={expanded}
            className={`block w-full text-start [unicode-bidi:plaintext] text-[13px] leading-relaxed text-zinc-100 whitespace-pre-wrap break-words rounded ${expanded ? "" : "line-clamp-2"} ${FOCUS_RING}`}
          >
            {shown}
          </button>
          {(clamped || expanded) && (
            <button
              type="button"
              onClick={() => setExpanded((e) => !e)}
              aria-hidden
              tabIndex={-1}
              className="mt-0.5 flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-100"
            >
              <IconChevronDown className={`w-3.5 h-3.5 transition-transform ${expanded ? "rotate-180" : ""}`} />
              {expanded ? "Show less" : "Show more"}
            </button>
          )}
          {hasAi && (
            <div role="group" aria-label="Version" className="mt-2 inline-flex p-0.5 gap-0.5 rounded-md border border-white/[0.08]">
              {(transform
                ? [
                    { spoken: false, label: "Changed", title: "The text after your change" },
                    { spoken: true, label: "Before", title: "The text you had selected" },
                  ]
                : [
                    { spoken: false, label: "AI version", title: aiTitle },
                    { spoken: true, label: "As spoken", title: "What you said, before AI and translation" },
                  ]
              ).map((v) => {
                const selected = showSpoken === v.spoken;
                return (
                  <button
                    key={v.label}
                    type="button"
                    title={v.title}
                    aria-pressed={selected}
                    onClick={() => setShowSpoken(v.spoken)}
                    className={`h-6 px-2 rounded text-xs transition-colors ${FOCUS_RING} ${
                      selected ? "bg-accent/[0.18] text-white ring-1 ring-inset ring-accent/40" : "text-zinc-400 hover:text-zinc-100"
                    }`}
                  >
                    {v.label}
                  </button>
                );
              })}
            </div>
          )}
          {expanded && !entry.hasAudio && !transform && (
            <p className="mt-2 text-[11px] text-zinc-400">
              {entry.engine === "cloud"
                ? "Cloud dictations keep no recording, so this one can't be transcribed again."
                : "Its recording is gone (Voki keeps the last 5 until you quit), so it can't be transcribed again."}
            </p>
          )}
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={copy}
            aria-label={hasAi && showSpoken ? (transform ? "Copy the text before" : "Copy as spoken") : "Copy"}
            title={hasAi && showSpoken ? (transform ? "Copy the text before" : "Copy as spoken") : "Copy"}
            className={ICON_BUTTON}
          >
            {copied ? <IconCheck className="w-4 h-4 text-emerald-400" /> : <IconCopy className="w-4 h-4" />}
          </button>
          {entry.hasAudio && !transform ? (
            <button
              type="button"
              onClick={openRetry}
              disabled={!canRetry}
              aria-label="Transcribe again"
              aria-expanded={retryOpen}
              title={canRetry ? "Transcribe again with another model or language" : "Download a model to transcribe again"}
              className={ICON_BUTTON}
            >
              <IconRefresh className="w-4 h-4" />
            </button>
          ) : (
            // Keeps Copy and Delete in the same place on every row
            <span aria-hidden className="w-8 h-8 shrink-0" />
          )}
          <button
            type="button"
            onClick={onDelete}
            aria-label="Delete"
            title="Delete"
            className={`${ICON_BUTTON} hover:text-red-400 hover:bg-red-500/[0.08]`}
          >
            <IconTrash className="w-4 h-4" />
          </button>
        </div>
      </div>

      {retryOpen && (
        <div className="mt-2.5 flex items-center flex-wrap gap-2">
          <select aria-label="Model" value={retryModel ?? ""} onChange={(e) => setRetryModel(e.target.value)} className={SMALL_SELECT}>
            {downloaded.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <select aria-label="Language" value={retryLanguage} onChange={(e) => setRetryLanguage(e.target.value)} className={SMALL_SELECT}>
            {(settings.languages?.length ?? 0) > 1 && <option value="detect">The language I spoke (detect)</option>}
            {[...new Set([...(settings.languages ?? []), entry.language])].map((code) => (
              <option key={code} value={code}>
                {languageName(code)}
              </option>
            ))}
          </select>
          <button type="button" onClick={retry} disabled={retrying || !retryModel} className={BUTTON}>
            {retrying ? <IconLoader2 className="w-4 h-4 animate-spin" /> : <IconRefresh className="w-4 h-4" />}
            {retrying ? "Transcribing…" : "Transcribe again"}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-300">
          {error}
        </p>
      )}
    </li>
  );
}
