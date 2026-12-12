import { useId, useRef, useState } from "react";
import { codePreview, practiceLanded } from "../../../lib/tour";
import type { DeveloperMode } from "../../../stores/appStore";
import { Keycaps } from "../../settings/HotkeyPicker";
import { FieldDescription, Segmented } from "../../settings/PreferencesForm";
import { BOX, CardFrame, IS_MAC, PracticeStatus, SettingsLink, TryPart, usePractice, type CardProps } from "../parts";

const SAY = "open paren x close paren";

const WHAT: Record<DeveloperMode, string> = {
  off: "Off: everything is pasted as normal text.",
  editors: `Recommended. On in code editors and terminals, like VS Code and ${IS_MAC ? "Terminal" : "Windows Terminal"}; off everywhere else.`,
  everywhere: "On in every app, including chat and email.",
};

/**
 * Developer mode, tried for real: the user dictates the spoken symbols into the
 * practice box, and the card shows what that becomes in a code editor with the
 * pipeline's own functions. Per-app rules are one link to Settings → Apps.
 */
export function DeveloperCard({ feature, settings, onUpdate, onOpenTab }: CardProps) {
  const mode = settings.developerMode;
  const [box, setBox] = useState("");
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const practice = usePractice("dictation", boxRef);
  const promptId = useId();
  const descId = useId();

  const landed = practiceLanded(box, practice.delivered);
  const preview = landed && practice.delivered ? codePreview(practice.delivered, mode, settings.vocabulary) : null;
  const verb = settings.hotkeyMode === "toggle" ? "Press" : "Hold";

  return (
    <CardFrame feature={feature}>
      <div>
        <FieldDescription.Provider value={descId}>
          <Segmented<DeveloperMode>
            label="Developer mode"
            value={mode}
            onChange={(v) => onUpdate("developerMode", v)}
            options={[
              { value: "off", label: "Off" },
              { value: "editors", label: "In code editors" },
              { value: "everywhere", label: "Everywhere" },
            ]}
          />
        </FieldDescription.Provider>
        <p id={descId} key={mode} className="try-settle text-xs leading-relaxed text-zinc-400 mt-2 min-h-[2lh]">
          {WHAT[mode]}
        </p>
      </div>

      <TryPart
        labelId={promptId}
        label={
          <>
            Say<span className="text-accent-light">“{SAY}”</span>
          </>
        }
      >
        <textarea
          ref={boxRef}
          aria-labelledby={promptId}
          value={box}
          onChange={(e) => setBox(e.target.value)}
          placeholder="What you say appears here"
          rows={2}
          spellCheck={false}
          dir="auto"
          className={`${BOX} min-h-[88px]`}
        />
        <PracticeStatus practice={practice} done={false} doneText="" waitingForPaste={!!practice.delivered && !landed}>
          {preview ? (
            <span key="result" className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-zinc-300">
              {preview.label}
              <code className="font-mono text-sm text-accent-light bg-white/[0.06] px-1.5 py-0.5 rounded">{preview.code}</code>
            </span>
          ) : (
            <>
              {verb}
              <Keycaps hotkey={settings.hotkey} />
              {settings.hotkeyMode === "toggle" ? "say it, then press it again." : "and say it."}
            </>
          )}
        </PracticeStatus>
      </TryPart>

      <p className="text-xs leading-relaxed text-zinc-400">
        A different setting for each app: <SettingsLink tab="apps" onOpenTab={onOpenTab} />
      </p>
    </CardFrame>
  );
}
