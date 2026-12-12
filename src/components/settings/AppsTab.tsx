import { useEffect, useId, useRef, useState } from "react";
import { IconChevronDown, IconPlus, IconTrash } from "@tabler/icons-react";
import type { AiMode, AppRule, AppSettings, DeveloperMode } from "../../stores/appStore";
import { loadSettingsFromDisk } from "../../hooks/useSettings";
import { isCodeApp, migrateDeveloperMode, resolveTypedApp } from "../../lib/profiles";
import { CASE_COMMANDS, SPOKEN_SYMBOLS } from "../../lib/devmode";
import { TARGET_LANGUAGES, WRITING_STYLES } from "../../lib/translation";
import { providerProblem } from "../../lib/enhance";
import { languageName } from "../../lib/languages";
import { Field, Segmented } from "./PreferencesForm";

const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70 focus-visible:ring-inset";
const BUTTON = `h-8 shrink-0 flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-white/[0.08] text-zinc-200 hover:bg-white/[0.06] hover:border-white/[0.16] transition-colors disabled:opacity-40 disabled:pointer-events-none ${FOCUS_RING}`;
const SMALL_SELECT =
  "w-full h-8 px-2 rounded-md border border-white/[0.08] bg-dark-base text-xs text-zinc-100 outline-none hover:border-white/[0.16] focus-visible:border-accent/60 cursor-pointer";
const LINK = `text-xs text-accent-light hover:text-white rounded ${FOCUS_RING}`;
const HELP = "text-xs leading-relaxed text-zinc-400";
const IS_MAC = navigator.userAgent.includes("Mac");
const UNDO_MS = 5000;

const MODE_NAMES: Record<AiMode, string> = { literal: "Off", light: "Light", rewrite: "Rewrite" };
const styleName = (v: string) => WRITING_STYLES.find((s) => s.value === v)?.label ?? v;
const targetName = (code: string) => TARGET_LANGUAGES.find((l) => l.value === code)?.label ?? languageName(code);

interface AppsTabProps {
  settings: AppSettings;
  onUpdate: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
  /** Open another Settings tab (the AI tab, to set AI up). */
  onOpenTab: (tab: "ai") => void;
}

/** Settings → Apps: Developer mode, and how Voki writes in particular apps. */
export function AppsTab({ settings, onUpdate, onOpenTab }: AppsTabProps) {
  const rules = settings.appRules ?? [];
  const devMode = migrateDeveloperMode(settings.developerMode);
  const [open, setOpen] = useState<string | null>(null);
  const [removed, setRemoved] = useState<{ rule: AppRule; index: number } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, []);

  const setRules = (next: AppRule[]) => onUpdate("appRules", next);
  const has = (id: string) => rules.some((r) => r.app.toLowerCase() === id.toLowerCase());
  const add = (app: { id: string; name: string }) => {
    if (has(app.id)) return reveal(app.id);
    setRules([...rules, { app: app.id, name: app.name }]);
    setOpen(app.id);
  };
  const remove = (index: number) => {
    const rule = rules[index];
    setRules(rules.filter((_, j) => j !== index));
    setRemoved({ rule, index });
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setRemoved(null), UNDO_MS);
  };
  const undo = () => {
    if (!removed) return;
    const next = [...rules];
    next.splice(Math.min(removed.index, next.length), 0, removed.rule);
    setRules(next);
    setRemoved(null);
  };
  /** Open a rule's card and bring it into view. */
  const reveal = (id: string) => {
    setOpen(id);
    requestAnimationFrame(() => document.getElementById(`rule-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
  };

  return (
    <div>
      <Field
        label="Developer mode"
        description="For dictating code. Say symbols in English, like “open paren”, “dot” or “underscore”, and “camel case get user name” for getUserName. A single phrase gets no capital letter or final period, and terminals get one line. “In code editors” covers the editors and terminals Voki knows, like VS Code and Windows Terminal."
      >
        <Segmented<DeveloperMode>
          label="Developer mode"
          value={devMode}
          onChange={(v) => onUpdate("developerMode", v)}
          options={[
            { value: "off", label: "Off" },
            { value: "editors", label: "In code editors" },
            { value: "everywhere", label: "Everywhere" },
          ]}
        />
      </Field>
      <SpokenCommands />

      <hr className="my-7 border-0 h-px bg-white/[0.06]" />

      <section>
        <p className="text-sm font-medium text-zinc-100">Rules for apps</p>
        <p className="text-xs leading-relaxed text-zinc-400 mt-1">
          Change how Voki writes in one app, like a formal rewrite in your email, or no AI cleanup in chat. Everything
          else uses your normal settings.
        </p>

        {removed && (
          <div role="status" className="mt-3 flex items-center justify-between gap-3 px-3.5 py-2 rounded-lg bg-white/[0.04] border border-white/[0.08]">
            <span className="text-xs text-zinc-300">Rule for {removed.rule.name} removed.</span>
            <button type="button" onClick={undo} className={`text-xs font-medium text-accent-light hover:text-white rounded px-1 ${FOCUS_RING}`}>
              Undo
            </button>
          </div>
        )}

        {rules.length > 0 && (
          <ul className="mt-3 space-y-2">
            {rules.map((rule, i) => (
              <RuleRow
                key={rule.app}
                rule={rule}
                settings={settings}
                devMode={devMode}
                open={open === rule.app}
                onToggle={() => setOpen((o) => (o === rule.app ? null : rule.app))}
                onChange={(r) => setRules(rules.map((x, j) => (j === i ? r : x)))}
                onRemove={() => remove(i)}
                onOpenAi={() => onOpenTab("ai")}
              />
            ))}
          </ul>
        )}

        <AddRule onAdd={add} hasRule={has} onReveal={reveal} />
      </section>
    </div>
  );
}

/** Every spoken symbol and case command, behind a disclosure. */
function SpokenCommands() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="mt-3">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className={`flex items-center gap-1 ${LINK}`}>
        <IconChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
        {open ? "Hide the spoken commands" : "See all spoken commands"}
      </button>
      {open && (
        <div id={id} className="mt-3 rounded-xl border border-white/[0.08] bg-dark-surface px-4 py-3">
          <p className={HELP}>Say these in English, whatever language you dictate in.</p>
          <ul className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1">
            {CASE_COMMANDS.map((c) => (
              <li key={c.words} className="flex items-baseline justify-between gap-3 text-xs">
                <span className="text-zinc-300">“{c.words}”</span>
                <code className="text-zinc-100">{c.example}</code>
              </li>
            ))}
            {SPOKEN_SYMBOLS.map((s) => (
              <li key={s.words} className="flex items-baseline justify-between gap-3 text-xs">
                <span className="text-zinc-300">“{s.words}”</span>
                <code className="text-zinc-100">{s.symbol}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

type Choice = "" | "on" | "off";
const choiceOf = (v: boolean | undefined): Choice => (v === undefined ? "" : v ? "on" : "off");
const valueOf = (c: string): boolean | undefined => (c === "" ? undefined : c === "on");

function RuleRow({
  rule,
  settings,
  devMode,
  open,
  onToggle,
  onChange,
  onRemove,
  onOpenAi,
}: {
  rule: AppRule;
  settings: AppSettings;
  devMode: DeveloperMode;
  open: boolean;
  onToggle: () => void;
  onChange: (r: AppRule) => void;
  onRemove: () => void;
  onOpenAi: () => void;
}) {
  const id = useId();
  const set = <K extends keyof AppRule>(key: K, value: AppRule[K]) => {
    const next = { ...rule, [key]: value };
    if (value === undefined) delete next[key];
    onChange(next);
  };

  // What "Default" means for this app
  const devDefault = devMode === "everywhere" || (devMode === "editors" && isCodeApp({ id: rule.app, name: rule.name }));
  const aiMode = rule.aiMode ?? settings.aiMode;
  const translating = rule.translate ?? settings.translationEnabled;
  const usesAi = aiMode !== "literal" || translating;
  const aiMissing = usesAi && providerProblem(settings.aiProvider) !== null;

  const changes = [
    rule.developer !== undefined && `Developer mode ${rule.developer ? "on" : "off"}`,
    rule.aiMode !== undefined && `Clean up: ${MODE_NAMES[rule.aiMode]}`,
    rule.writingStyle !== undefined && `Style: ${styleName(rule.writingStyle)}`,
    rule.translate !== undefined && (rule.translate ? `Translate into ${targetName(settings.targetLanguage)}` : "No translation"),
  ].filter(Boolean) as string[];

  return (
    <li id={`rule-${rule.app}`} className="rounded-xl border border-white/[0.08] bg-dark-surface">
      <div className="flex items-center gap-2 pl-4 pr-2 py-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={`${id}-body`}
          className={`flex-1 min-w-0 flex items-center gap-2 py-1 text-left rounded ${FOCUS_RING}`}
        >
          <IconChevronDown className={`w-4 h-4 shrink-0 text-zinc-400 transition-transform ${open ? "rotate-180" : ""}`} />
          <span className="text-[13px] font-medium text-zinc-100 shrink-0" title={rule.app}>
            {rule.name}
          </span>
          <span className="text-xs text-zinc-400 truncate">{changes.length ? changes.join(" · ") : "No changes yet"}</span>
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove the rule for ${rule.name}`}
          title="Remove rule"
          className={`w-8 h-8 shrink-0 flex items-center justify-center rounded-md text-zinc-500 hover:text-red-400 hover:bg-red-500/[0.08] transition-colors ${FOCUS_RING}`}
        >
          <IconTrash className="w-4 h-4" />
        </button>
      </div>
      {open && (
        <div id={`${id}-body`} className="px-4 pb-3">
          <div className="grid grid-cols-2 gap-x-3 gap-y-2">
            <Labeled id={`${id}-dev`} label="Developer mode">
              <select id={`${id}-dev`} value={choiceOf(rule.developer)} onChange={(e) => set("developer", valueOf(e.target.value))} className={SMALL_SELECT}>
                <option value="">Default ({devDefault ? "On" : "Off"})</option>
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </Labeled>
            <Labeled id={`${id}-ai`} label="Clean up">
              <select
                id={`${id}-ai`}
                value={rule.aiMode ?? ""}
                onChange={(e) => set("aiMode", (e.target.value || undefined) as AiMode | undefined)}
                className={SMALL_SELECT}
              >
                <option value="">Default ({MODE_NAMES[settings.aiMode]})</option>
                <option value="literal">Off</option>
                <option value="light">Light</option>
                <option value="rewrite">Rewrite</option>
              </select>
            </Labeled>
            <Labeled id={`${id}-tr`} label={`Translate into ${targetName(settings.targetLanguage)}`}>
              <select id={`${id}-tr`} value={choiceOf(rule.translate)} onChange={(e) => set("translate", valueOf(e.target.value))} className={SMALL_SELECT}>
                <option value="">Default ({settings.translationEnabled ? "On" : "Off"})</option>
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </Labeled>
            {(aiMode === "rewrite" || translating) && (
              <Labeled id={`${id}-style`} label="Writing style">
                <select id={`${id}-style`} value={rule.writingStyle ?? ""} onChange={(e) => set("writingStyle", e.target.value || undefined)} className={SMALL_SELECT}>
                  <option value="">Default ({styleName(settings.writingStyle || "none")})</option>
                  {WRITING_STYLES.filter((s) => s.value !== "custom").map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </Labeled>
            )}
          </div>
          {aiMissing && (
            <p className="mt-2 text-xs text-amber-200">
              Clean up and translation need AI, which isn't set up yet.{" "}
              <button type="button" onClick={onOpenAi} className={`underline underline-offset-2 hover:text-white rounded ${FOCUS_RING}`}>
                Set up AI
              </button>
            </p>
          )}
        </div>
      )}
    </li>
  );
}

function Labeled({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="block text-[11px] text-zinc-400 mb-1">
        {label}
      </label>
      {children}
    </div>
  );
}

/** Add a rule for an app you've dictated into, or one you name. */
function AddRule({
  onAdd,
  hasRule,
  onReveal,
}: {
  onAdd: (app: { id: string; name: string }) => void;
  hasRule: (id: string) => boolean;
  onReveal: (id: string) => void;
}) {
  const [recent, setRecent] = useState<{ id: string; name: string }[]>([]);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const typedId = useId();
  const helpId = useId();

  useEffect(() => {
    // The overlay notes the apps (in settings on disk), so read them fresh
    loadSettingsFromDisk().then((s) => setRecent(s?.recentApps ?? []));
  }, []);

  const addTyped = () => {
    const app = resolveTypedApp(typed, recent, IS_MAC);
    if (!app) return;
    onAdd(app);
    setTyped("");
    setTyping(false);
  };

  return (
    <div className="mt-4 space-y-3">
      {recent.length > 0 ? (
        <div>
          <p className="text-xs text-zinc-400 mb-2">Apps you've dictated into:</p>
          <div className="flex flex-wrap gap-1.5">
            {recent.map((a) =>
              hasRule(a.id) ? (
                <button key={a.id} type="button" onClick={() => onReveal(a.id)} className={`${BUTTON} text-zinc-400`}>
                  {a.name}
                  <span className="text-[11px] text-zinc-400">· has a rule</span>
                </button>
              ) : (
                <button key={a.id} type="button" onClick={() => onAdd(a)} className={BUTTON} aria-label={`Add a rule for ${a.name}`}>
                  <IconPlus className="w-3.5 h-3.5" />
                  {a.name}
                </button>
              ),
            )}
          </div>
        </div>
      ) : (
        <p className={HELP}>Dictate into any app once, and it shows up here. Click it to add a rule.</p>
      )}

      {typing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addTyped();
          }}
        >
          <label htmlFor={typedId} className="block text-xs text-zinc-300 mb-1.5">
            App
          </label>
          <div className="flex items-center gap-2">
            <input
              id={typedId}
              value={typed}
              autoFocus
              spellCheck={false}
              aria-describedby={helpId}
              placeholder={IS_MAC ? "e.g. Slack" : "e.g. Slack or slack.exe"}
              onChange={(e) => setTyped(e.target.value)}
              className="flex-1 min-w-0 h-8 rounded-lg bg-dark-surface border border-white/[0.08] px-3 text-[13px] text-zinc-100 placeholder:text-zinc-400 outline-none hover:border-white/[0.16] focus-visible:border-accent/60 focus-visible:ring-2 focus-visible:ring-accent/25 transition-colors"
            />
            <button type="submit" disabled={!typed.trim()} className={BUTTON}>
              <IconPlus className="w-4 h-4" />
              Add
            </button>
          </div>
          <p id={helpId} className={`${HELP} mt-1.5`}>
            Easiest: dictate into the app once and it appears above.{" "}
            {IS_MAC ? "Or type its bundle id, like com.tinyspeck.slackmacgap." : "Or type its name or its program file, like slack.exe."}
          </p>
        </form>
      ) : (
        <button type="button" onClick={() => setTyping(true)} className={LINK}>
          App not listed?
        </button>
      )}
    </div>
  );
}
