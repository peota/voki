import { useEffect, useId, useRef, useState } from "react";
import { IconX } from "@tabler/icons-react";
import { addWords, practiceLanded, wordInPractice } from "../../../lib/tour";
import { Keycaps } from "../../settings/HotkeyPicker";
import { BOX, CardFrame, FOCUS_RING, PracticeStatus, SOFT, TryPart, usePractice, type CardProps } from "../parts";

/** How many dictionary words the card lists before "and N more". */
const SHOWN = 10;

/**
 * Adds names and terms to the real dictionary (`vocabulary`, the Dictionary
 * tab's list), then the user says a sentence with one into the practice box:
 * passes when a delivered dictation lands in the box and spells the word.
 */
export function WordsCard({ feature, settings, onUpdate }: CardProps) {
  const vocabulary = settings.vocabulary ?? [];
  const [draft, setDraft] = useState("");
  // Words added on this card, to mark them and to name the newest in the prompt
  const [added, setAdded] = useState<string[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [box, setBox] = useState("");
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const practice = usePractice("dictation", boxRef);
  const inputId = useId();
  const promptId = useId();

  const add = () => {
    const r = addWords(vocabulary, draft);
    if (r.added.length) {
      onUpdate("vocabulary", r.next);
      setAdded((prev) => [...prev, ...r.added]);
    }
    setNote(r.already.length ? `${r.already.join(", ")} ${r.already.length > 1 ? "are" : "is"} already in your dictionary.` : null);
    if (r.added.length || r.already.length) setDraft("");
  };

  const remove = (word: string) => {
    onUpdate(
      "vocabulary",
      vocabulary.filter((w) => w !== word),
    );
    setAdded((prev) => prev.filter((w) => w !== word));
    setNote(null);
  };

  // The prompt names the newest word added here, else the newest in the dictionary
  const target = [...added].reverse().find((w) => vocabulary.includes(w)) ?? vocabulary[vocabulary.length - 1];
  const now = wordInPractice(box, practice.delivered, vocabulary, added);
  // Once it worked it stays worked, whatever is dictated after
  const [earned, setEarned] = useState<string | null>(null);
  useEffect(() => {
    if (now && !earned) setEarned(now);
  }, [now, earned]);
  const hit = earned ?? now;
  const landed = practiceLanded(box, practice.delivered);
  const isNew = new Set(added.map((w) => w.toLowerCase()));
  const shown = vocabulary.slice(-SHOWN).reverse();
  const more = vocabulary.length - shown.length;
  const verb = settings.hotkeyMode === "toggle" ? "Press" : "Hold";

  return (
    <CardFrame feature={feature}>
      <div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <label htmlFor={inputId} className="sr-only">
            Add a word or name to your dictionary
          </label>
          <input
            id={inputId}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setNote(null);
            }}
            placeholder="A name, product or term"
            dir="auto"
            spellCheck={false}
            autoComplete="off"
            className="flex-1 min-w-0 h-10 px-3 rounded-lg border border-white/[0.08] bg-dark-surface text-sm text-white placeholder:text-zinc-400 outline-none transition-[border-color,box-shadow] duration-150 hover:border-white/[0.16] focus:border-accent/60 focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-accent)_14%,transparent)]"
          />
          <button type="submit" disabled={!draft.trim()} className={`${SOFT} h-10 px-4`}>
            Add
          </button>
        </form>
        <p role="status" aria-live="polite" className="text-xs text-zinc-400 mt-2 empty:hidden">
          {note}
        </p>

        <div className="mt-3 min-h-7">
          {shown.length > 0 ? (
            <ul aria-label="Your dictionary" className="flex flex-wrap gap-1.5">
              {shown.map((word) => (
                <li
                  key={word}
                  className={`inline-flex items-center gap-0.5 h-7 pl-2.5 pr-1 rounded-md border text-xs ${
                    isNew.has(word.toLowerCase()) ? "try-settle border-accent/45 text-accent-light" : "border-white/[0.08] bg-dark-elevated text-zinc-300"
                  }`}
                >
                  <span dir="auto" className="max-w-[220px] truncate">
                    {word}
                  </span>
                  <button
                    type="button"
                    onClick={() => remove(word)}
                    aria-label={`Remove ${word}`}
                    title="Remove"
                    className={`w-5 h-5 grid place-items-center rounded text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors ${FOCUS_RING}`}
                  >
                    <IconX size={12} stroke={2.5} aria-hidden />
                  </button>
                </li>
              ))}
              {more > 0 && <li className="inline-flex items-center h-7 px-1 text-xs text-zinc-400">and {more} more in Settings → Dictionary</li>}
            </ul>
          ) : (
            // Empty: what a word looks like here, clearly an example and not in the dictionary
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-400">
              <span className="sr-only">Your dictionary is empty.</span>
              <span aria-hidden>For example</span>
              {["Shachar", "ivrit.ai", "kubectl"].map((w) => (
                <span aria-hidden key={w} className="inline-flex items-center h-7 px-2.5 rounded-md border border-dashed border-white/[0.12] text-zinc-400">
                  {w}
                </span>
              ))}
            </p>
          )}
        </div>
      </div>

      <TryPart
        labelId={promptId}
        label={
          target ? (
            <>
              Now say a sentence with
              <b dir="auto" className="font-semibold text-accent-light">
                {target}
              </b>
            </>
          ) : (
            "Then say a sentence with it"
          )
        }
      >
        <textarea
          ref={boxRef}
          aria-labelledby={promptId}
          value={box}
          onChange={(e) => setBox(e.target.value)}
          placeholder="Your sentence appears here"
          rows={3}
          spellCheck={false}
          dir="auto"
          className={`${BOX} min-h-[112px]`}
        />
        <PracticeStatus
          practice={practice}
          done={!!hit}
          doneText={
            <>
              Spelled your way:
              <b dir="auto" className="font-semibold">
                {hit}
              </b>
            </>
          }
          waitingForPaste={!!practice.delivered && !landed}
        >
          {practice.delivered && landed && target && !hit ? (
            <span className="text-zinc-300">
              No <span dir="auto">{target}</span> in that one. Try a sentence that uses it.
            </span>
          ) : target ? (
            <>
              {verb}
              <Keycaps hotkey={settings.hotkey} />
              {settings.hotkeyMode === "toggle" ? "say it, then press it again." : "and say it."}
            </>
          ) : (
            "Add a word above first."
          )}
        </PracticeStatus>
      </TryPart>
    </CardFrame>
  );
}
