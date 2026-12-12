import { useEffect, useRef, useState } from "react";
import { aiReady, detectLocalAi, isLocalUrl, PRESETS, type LocalAi } from "../../../lib/enhance";
import { cleanupExample } from "../../../lib/features";
import { postProcess } from "../../../lib/pipeline";
import { dataFlows } from "../../../lib/privacy";
import { aiServiceName, lastTryText, localProvider } from "../../../lib/tour";
import type { AiMode, AppSettings } from "../../../stores/appStore";
import { Segmented } from "../../settings/PreferencesForm";
import { CardFrame, IS_MAC, SettingsLink, SOFT, type CardProps } from "../parts";

/** What each local app is, for someone who has never heard of it. */
const GLOSS: Record<LocalAi["preset"], string> = {
  ollama: "a free app that runs AI on this computer",
  lmstudio: "a free app that runs AI on this computer",
};

type CleanMode = Exclude<AiMode, "literal">;
type Run = { status: "idle" } | { status: "running" } | { status: "done"; text: string; spoken: string } | { status: "error"; message: string };

const MODE_NAME: Record<CleanMode, string> = { light: "Light", rewrite: "Rewrite" };

/**
 * AI cleanup: Off / Light / Rewrite, with the example leading with the cleaned-up
 * version and the spoken words under it. Without AI, Light and Rewrite are shown
 * but not saved ("Set up AI first", the setup element highlighted); setting up AI
 * here saves the choice. With AI ready and a sentence from Try it (memory only),
 * "Clean up my sentence" runs the real pipeline on it. With no AI it looks for
 * Ollama or LM Studio on this computer (only while this card is shown) and offers
 * it in one click; otherwise one line points to Settings → AI. Never asks for an API key.
 */
export function CleanupCard({ feature, settings, onUpdate, onOpenTab }: CardProps) {
  const ready = aiReady(settings);
  // Light or Rewrite chosen before AI is set up: shown, not saved
  const [wanted, setWanted] = useState<CleanMode | null>(null);
  const mode: AiMode = !ready && wanted ? wanted : settings.aiMode;
  // null while looking
  const [found, setFound] = useState<LocalAi[] | null>(ready ? [] : null);
  const [mine] = useState(lastTryText);
  const [run, setRun] = useState<Run>({ status: "idle" });
  const live = useRef(true);
  // Each run and each mode change gets a number; a result for an older one is dropped
  const runId = useRef(0);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (ready) return;
    detectLocalAi()
      .then((servers) => live.current && setFound(servers))
      .catch(() => live.current && setFound([]));
    // Once per showing of the card: a provider set here makes it ready, and it stops mattering
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A result is for the mode it was made with
  useEffect(() => {
    runId.current++;
    setRun({ status: "idle" });
  }, [mode]);

  const choose = (v: AiMode) => {
    if (ready || v === "literal") {
      setWanted(null);
      onUpdate("aiMode", v);
    } else setWanted(v);
  };

  const useProvider = (p: AppSettings["aiProvider"]) => {
    onUpdate("aiProvider", p);
    // The mode chosen while it wasn't set up: saved now that it works
    if (wanted) onUpdate("aiMode", wanted);
    setWanted(null);
  };

  const runMode: CleanMode = mode === "literal" ? "light" : mode;
  const cleanUp = async () => {
    if (!mine) return;
    const id = ++runId.current;
    const current = () => live.current && id === runId.current;
    setRun({ status: "running" });
    try {
      // Only the cleanup: no translation, and not as code (this window isn't an editor)
      const r = await postProcess(mine, { ...settings, aiMode: runMode, translationEnabled: false, developerMode: "off" });
      if (!current()) return;
      if (r.aiError || r.aiSkipped) setRun({ status: "error", message: r.aiError ?? r.aiSkipped ?? "" });
      else setRun({ status: "done", text: r.text, spoken: r.original });
    } catch (err) {
      if (current()) setRun({ status: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };

  const local = ready && isLocalUrl(settings.aiProvider.baseUrl);
  const privacy = local ? "Your text stays on this computer." : dataFlows(settings, { mac: IS_MAC }).find((f) => f.id === "ai")?.detail;
  // The one local app to offer: the first with a model, else the first running
  const offer = found?.find((s) => s.models.length) ?? found?.[0];
  const blocked = !ready && !!wanted;

  const yours = run.status === "done";
  // Leads with the good outcome: Light's version while Off is chosen
  const exampleMode: CleanMode = mode === "rewrite" ? "rewrite" : "light";
  const result = yours ? run.text : cleanupExample(exampleMode);
  const spoken = yours ? run.spoken : cleanupExample("literal");

  let setup: React.ReactNode;
  if (found === null) {
    setup = (
      <p className="min-h-[60px] flex items-center text-xs text-zinc-400" role="status">
        Looking for an AI app on this computer…
      </p>
    );
  } else if (offer) {
    setup = <LocalAiRow server={offer} highlight={blocked} onUse={useProvider} />;
  } else {
    setup = (
      <p className={`min-h-[60px] flex flex-wrap items-center gap-x-1.5 text-xs leading-relaxed ${blocked ? "text-zinc-200" : "text-zinc-400"}`}>
        No AI app found on this computer.
        <SettingsLink tab="ai" onOpenTab={onOpenTab}>
          Set up AI in Settings (ends the tour)
        </SettingsLink>
      </p>
    );
  }

  return (
    <CardFrame feature={feature}>
      <Segmented<AiMode>
        label="Cleanup"
        value={mode}
        onChange={choose}
        options={[
          { value: "literal", label: "Off" },
          { value: "light", label: "Light", note: ready ? undefined : "needs AI" },
          { value: "rewrite", label: "Rewrite", note: ready ? undefined : "needs AI" },
        ]}
      />

      {/* The cleaned-up version, then the words as spoken */}
      <figure key={`${exampleMode}-${yours}`} className="try-settle min-h-[104px]">
        <figcaption className="text-xs text-zinc-400 mb-2">
          {yours
            ? `Your sentence from Try it, with ${MODE_NAME[runMode]}`
            : `Example, with ${MODE_NAME[exampleMode]}${mode === "literal" ? ". Off pastes it as spoken." : ""}`}
        </figcaption>
        <p dir="auto" className="text-base leading-snug text-white text-pretty [unicode-bidi:plaintext] text-start">
          {result}
        </p>
        <p dir="auto" className="mt-2 text-[13px] leading-relaxed text-zinc-400 [unicode-bidi:plaintext] text-start">
          <span className="text-xs mr-2">as spoken</span>
          {spoken}
        </p>
      </figure>

      {ready ? (
        <div className="space-y-3">
          {mine && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <button type="button" onClick={cleanUp} disabled={run.status === "running"} className={`${SOFT} h-9 px-3.5`}>
                {run.status === "running"
                  ? "Cleaning up…"
                  : mode === "literal"
                    ? "Try Light on my sentence"
                    : yours
                      ? "Clean it up again"
                      : "Clean up my sentence"}
              </button>
              <p role="status" aria-live="polite" className="min-w-0 flex-1 text-xs leading-relaxed [overflow-wrap:anywhere] empty:hidden">
                {run.status === "error" ? <span className="text-amber-300">Couldn't clean it up: {run.message}</span> : null}
              </p>
            </div>
          )}
          <p className="text-xs leading-relaxed text-zinc-400">
            Using <span className="text-zinc-200">{aiServiceName(settings.aiProvider)}</span>
            {settings.aiProvider.model && <> · {settings.aiProvider.model}</>}. {privacy}
          </p>
        </div>
      ) : (
        <div>
          <p role="status" aria-live="polite" className="text-[13px] font-medium text-accent-light empty:hidden mb-2.5">
            {blocked ? `Set up AI first. ${MODE_NAME[wanted!]} is saved once it's set up.` : null}
          </p>
          {setup}
        </div>
      )}
    </CardFrame>
  );
}

/** Ollama or LM Studio, running on this computer: what it is, and one click to use it. */
function LocalAiRow({
  server,
  highlight,
  onUse,
}: {
  server: LocalAi;
  /** "Set up AI first": this is the way. */
  highlight: boolean;
  onUse: (p: AppSettings["aiProvider"]) => void;
}) {
  const name = PRESETS[server.preset].label;
  const provider = localProvider(server);
  return (
    <div
      className={`try-settle px-3.5 py-3 rounded-[10px] border transition-colors duration-200 ${
        highlight ? "border-accent/60 bg-accent/[0.06]" : "border-white/[0.08] bg-dark-surface"
      }`}
    >
      <p className="text-sm text-zinc-100">
        <span className="font-medium">{name}</span>
        <span className="text-zinc-400"> — {GLOSS[server.preset]}</span>
      </p>
      <p className="text-xs leading-relaxed text-zinc-400 mt-1">
        {provider
          ? `It's running now, with ${provider.model}. Nothing you say leaves your ${IS_MAC ? "Mac" : "PC"}.`
          : `It's running, but has no AI model yet. Download one in ${name}, then come back to this card.`}
      </p>
      {provider && (
        <button type="button" onClick={() => onUse(provider)} className={`${SOFT} h-9 px-3.5 mt-3`}>
          Use {name}
        </button>
      )}
    </div>
  );
}
