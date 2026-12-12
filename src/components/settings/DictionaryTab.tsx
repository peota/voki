import { useEffect, useRef, useState } from "react";
import { IconArrowRight, IconPlus, IconTrash, IconX } from "@tabler/icons-react";
import type { AppSettings } from "../../stores/appStore";
import type { ReplacementRule } from "../../lib/replacements";
import { MAX_KEYTERMS, normalizeVocabulary } from "../../lib/vocabulary";

const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70 focus-visible:ring-inset";

const INPUT =
  "w-full min-w-0 rounded-md bg-transparent px-2.5 text-[13px] text-zinc-100 placeholder:text-zinc-400 outline-none border border-transparent hover:border-white/[0.1] focus-visible:border-accent/60 focus-visible:ring-2 focus-visible:ring-accent/25 transition-colors";

/** How long a removed word or rule can be brought back. */
const UNDO_MS = 5000;

interface DictionaryTabProps {
  settings: AppSettings;
  onUpdate: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
}

/** "Removed …. Undo" for a few seconds after a removal. */
function useUndo() {
  const [pending, setPending] = useState<{ label: string; restore: () => void } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const offer = (label: string, restore: () => void) => {
    if (timer.current) clearTimeout(timer.current);
    setPending({ label, restore });
    timer.current = setTimeout(() => setPending(null), UNDO_MS);
  };
  const bar = pending && (
    <div role="status" className="mt-3 flex items-center justify-between gap-3 px-3.5 py-2 rounded-lg bg-white/[0.04] border border-white/[0.08]">
      <span dir="auto" className="text-xs text-zinc-300 [unicode-bidi:plaintext]">
        Removed “{pending.label}”.
      </span>
      <button
        type="button"
        onClick={() => {
          pending.restore();
          setPending(null);
        }}
        className={`text-xs font-medium text-accent-light hover:text-white rounded px-1 ${FOCUS_RING}`}
      >
        Undo
      </button>
    </div>
  );
  return { offer, bar };
}

/** Settings → Dictionary: words Voki should know, and phrases it swaps. */
export function DictionaryTab({ settings, onUpdate }: DictionaryTabProps) {
  return (
    <div>
      <VocabularyEditor terms={settings.vocabulary ?? []} onSave={(terms) => onUpdate("vocabulary", terms)} />
      <hr className="my-7 border-0 h-px bg-white/[0.06]" />
      <ReplacementsEditor rules={settings.replacements ?? []} onSave={(rules) => onUpdate("replacements", rules)} />
    </div>
  );
}

function ReplacementsEditor({ rules, onSave }: { rules: ReplacementRule[]; onSave: (rules: ReplacementRule[]) => void }) {
  // Rows being edited, including blank ones; saved when a field loses focus
  const [rows, setRows] = useState<ReplacementRule[]>(rules);
  const { offer, bar } = useUndo();

  // Only rules with something to listen for can ever apply
  const save = (next: ReplacementRule[]) => {
    const kept = next.filter((r) => r.from.trim());
    if (JSON.stringify(kept) !== JSON.stringify(rules)) onSave(kept);
  };

  const edit = (i: number, field: keyof ReplacementRule, value: string) =>
    setRows((prev) => prev.map((r, j) => (j === i ? { ...r, [field]: value } : r)));

  const remove = (i: number) => {
    const before = rows;
    const next = rows.filter((_, j) => j !== i);
    setRows(next);
    save(next);
    if (before[i].from.trim()) {
      offer(before[i].from.trim(), () => {
        setRows(before);
        save(before);
      });
    }
  };

  return (
    <section>
      <p id="replacements-label" className="text-sm font-medium text-zinc-100">
        Replacements
      </p>
      <p className="text-xs leading-relaxed text-zinc-400 mt-1">
        Swap something you say for something else, like “btw” → “by the way”, or “my address” → your full address.
        Whole words, any capitalization. Applied first, before AI cleanup and translation. Leave the right side empty
        to remove the word.
      </p>

      {rows.length > 0 ? (
        <ul
          aria-labelledby="replacements-label"
          className="mt-3 rounded-xl border border-white/[0.08] bg-dark-surface divide-y divide-white/[0.06]"
        >
          {rows.map((rule, i) => {
            const removes = rule.from.trim() !== "" && rule.to === "";
            const toValue = rule.to.replace(/\\n/g, "\n");
            return (
              <li key={i} className="flex items-start gap-1.5 px-2 py-1.5">
                <input
                  value={rule.from}
                  dir="auto"
                  aria-label="When I say"
                  placeholder="When I say…"
                  onChange={(e) => edit(i, "from", e.target.value)}
                  onBlur={() => save(rows)}
                  className={`${INPUT} h-8`}
                />
                <IconArrowRight className="w-4 h-4 mt-2 shrink-0 text-zinc-500" aria-hidden />
                <textarea
                  value={toValue}
                  dir="auto"
                  rows={Math.min(4, toValue.split("\n").length)}
                  aria-label="Write"
                  placeholder={removes ? "(remove this word)" : "Write…"}
                  onChange={(e) => edit(i, "to", e.target.value)}
                  onBlur={() => save(rows)}
                  className={`${INPUT} py-[5px] leading-[20px] resize-none ${removes ? "placeholder:italic placeholder:text-amber-200/80" : ""}`}
                />
                <button
                  type="button"
                  onClick={() => remove(i)}
                  aria-label={`Remove ${rule.from || "this replacement"}`}
                  title="Remove"
                  className={`w-8 h-8 shrink-0 flex items-center justify-center rounded-md text-zinc-500 hover:text-red-400 hover:bg-red-500/[0.08] transition-colors ${FOCUS_RING}`}
                >
                  <IconTrash className="w-4 h-4" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        // An example of what a rule looks like, until there is one
        <div aria-hidden className="mt-3 flex items-center gap-2 px-3.5 py-2.5 rounded-xl border border-dashed border-white/[0.08] text-[13px] text-zinc-400">
          <span>btw</span>
          <IconArrowRight className="w-4 h-4 shrink-0" />
          <span>by the way</span>
        </div>
      )}
      {rows.length > 0 && <p className="text-xs text-zinc-400 mt-2">Press Enter in a “Write…” field to add a line break.</p>}

      {bar}

      <button
        type="button"
        onClick={() => setRows((prev) => [...prev, { from: "", to: "" }])}
        className={`mt-3 h-8 flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-white/[0.08] text-zinc-200 hover:bg-white/[0.06] hover:border-white/[0.16] transition-colors ${FOCUS_RING}`}
      >
        <IconPlus className="w-4 h-4" />
        Add replacement
      </button>
    </section>
  );
}

function VocabularyEditor({ terms, onSave }: { terms: string[]; onSave: (terms: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const { offer, bar } = useUndo();

  const add = () => {
    // Several at once: "Voki, Tauri, Deepgram"
    const next = normalizeVocabulary([...terms, ...draft.split(/[,\n]/)]);
    if (next.length !== terms.length) onSave(next);
    setDraft("");
  };
  const remove = (term: string) => {
    const before = terms;
    onSave(terms.filter((t) => t !== term));
    offer(term, () => onSave(before));
  };

  return (
    <section>
      <p className="text-sm font-medium text-zinc-100">Vocabulary</p>
      <p className="text-xs leading-relaxed text-zinc-400 mt-1">
        Words Voki gets wrong: names, brands and jargon, written the way they should be spelled, like “Shira Cohen”
        or “Monday.com”.
        {terms.length > MAX_KEYTERMS && ` The cloud engine uses the first ${MAX_KEYTERMS}.`}
      </p>

      {terms.length > 0 && (
        <ul aria-label="Vocabulary" className="mt-3 flex flex-wrap gap-1.5">
          {terms.map((term) => (
            <li
              key={term}
              dir="auto"
              className="[unicode-bidi:plaintext] h-7 flex items-center gap-1 pl-2.5 pr-1 rounded-md bg-white/[0.05] border border-white/[0.08] text-[13px] text-zinc-100"
            >
              {term}
              <button
                type="button"
                onClick={() => remove(term)}
                aria-label={`Remove ${term}`}
                className={`w-5 h-5 flex items-center justify-center rounded text-zinc-500 hover:text-zinc-100 hover:bg-white/[0.08] transition-colors ${FOCUS_RING}`}
              >
                <IconX className="w-3.5 h-3.5" />
              </button>
            </li>
          ))}
        </ul>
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
          dir="auto"
          aria-label="Add words"
          placeholder="Add words or names, separated by commas…"
          onChange={(e) => setDraft(e.target.value)}
          className="flex-1 min-w-0 h-8 rounded-lg bg-dark-surface border border-white/[0.08] px-3 text-[13px] text-zinc-100 placeholder:text-zinc-400 outline-none hover:border-white/[0.16] focus-visible:border-accent/60 focus-visible:ring-2 focus-visible:ring-accent/25 transition-colors"
        />
        <button
          type="submit"
          disabled={!draft.trim()}
          className={`h-8 shrink-0 flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-white/[0.08] text-zinc-200 hover:bg-white/[0.06] hover:border-white/[0.16] transition-colors disabled:opacity-40 disabled:pointer-events-none ${FOCUS_RING}`}
        >
          <IconPlus className="w-4 h-4" />
          Add
        </button>
      </form>
      {bar}
    </section>
  );
}
