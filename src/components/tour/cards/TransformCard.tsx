import { useId, useRef, useState } from "react";
import { offerTransformKeys, transformLanded } from "../../../lib/tour";
import { HotkeyPicker, Keycaps } from "../../settings/HotkeyPicker";
import { useOptionalHotkeys } from "../../settings/PasteHotkeys";
import { BOX, CardFrame, IS_MAC, PracticeStatus, QUIET, SOFT, TryPart, usePractice, type CardProps } from "../parts";

export const TRANSFORM_SAMPLE = "hey can u send me the file by tomorrow";

/**
 * Change selected text by voice, tried on a real text box: the user selects the
 * sentence and uses the real transform hotkey. Passes when keys are set and the
 * box holds the text Voki reports it delivered. The tour shows this card only
 * with AI set up (features.ts `shownWhen`).
 */
export function TransformCard({ feature, settings, onUpdate }: CardProps) {
  const [text, setText] = useState(TRANSFORM_SAMPLE);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const practice = usePractice("transform", boxRef);
  const { errors, set } = useOptionalHotkeys({ settings, onUpdate });
  const boxId = useId();
  const keysId = useId();

  const hotkey = settings.transformHotkey ?? "";
  const passed = !!hotkey && transformLanded(text, practice.delivered, TRANSFORM_SAMPLE);
  const offer = offerTransformKeys(settings, IS_MAC);
  const error = errors.transformHotkey;
  const verb = settings.hotkeyMode === "toggle" ? "press" : "hold";

  return (
    <CardFrame feature={feature}>
      <TryPart labelId={boxId} label="Select this sentence">
        <textarea
          ref={boxRef}
          aria-labelledby={boxId}
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={2}
          spellCheck={false}
          dir="auto"
          className={`${BOX} min-h-[76px]`}
        />
        <PracticeStatus
          practice={practice}
          done={passed}
          doneText="Changed. It works the same way in any app."
          workingText="Changing the text…"
          waitingForPaste={!!practice.delivered && !passed}
        >
          {hotkey ? (
            <>
              Then {verb}
              <Keycaps hotkey={hotkey} mac={IS_MAC} />
              and say <span className="text-zinc-200">“make it polite”</span>.
            </>
          ) : (
            "Choose keys below first."
          )}
        </PracticeStatus>
      </TryPart>

      <div>
        <p id={keysId} className="text-sm font-medium text-zinc-100 mb-2.5">
          Keys for changing text
        </p>
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <HotkeyPicker
              compact
              hideLabel
              label="Keys for changing text"
              mac={IS_MAC}
              emptyLabel="Click to choose keys"
              value={hotkey}
              onChange={(v) => set("transformHotkey", v)}
            />
          </div>
          {offer && (
            <button type="button" onClick={() => set("transformHotkey", offer.hotkey)} className={`${SOFT} h-11 px-3.5`}>
              Use {offer.label}
            </button>
          )}
        </div>
        {(error || hotkey) && (
          <div className="flex items-start justify-between gap-4 mt-2">
            <p className="text-xs leading-relaxed text-red-300" role="alert">
              {error}
            </p>
            {hotkey && (
              <button type="button" onClick={() => set("transformHotkey", "")} className={QUIET}>
                Remove hotkey
              </button>
            )}
          </div>
        )}
      </div>
    </CardFrame>
  );
}
