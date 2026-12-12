import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { AppSettings } from "../../stores/appStore";
import { pasteLastConflict } from "../../lib/history";
import { HotkeyPicker } from "./HotkeyPicker";

const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70 focus-visible:ring-inset";
const IS_MAC = navigator.userAgent.includes("Mac");

type PasteHotkey = "pasteLastHotkey" | "pasteOriginalHotkey" | "transformHotkey";
const COMMANDS: Record<PasteHotkey, string> = {
  pasteLastHotkey: "update_paste_last_hotkey",
  pasteOriginalHotkey: "update_paste_original_hotkey",
  transformHotkey: "update_transform_hotkey",
};
const KEYS: PasteHotkey[] = ["pasteLastHotkey", "pasteOriginalHotkey", "transformHotkey"];

type Props = {
  settings: AppSettings;
  onUpdate: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
};

/**
 * Registers one of the optional hotkeys, reporting conflicts and keys other apps hold.
 * Also used by the tour's cards, so they follow the same rules.
 */
export function useOptionalHotkeys({ settings, onUpdate }: Props) {
  const [errors, setErrors] = useState<Partial<Record<PasteHotkey, string>>>({});

  const set = async (key: PasteHotkey, hotkey: string) => {
    const others = KEYS.filter((k) => k !== key).map((k) => settings[k] ?? "");
    const setError = (msg: string | undefined) => setErrors((prev) => ({ ...prev, [key]: msg }));
    const conflict = pasteLastConflict(hotkey, settings.hotkey, ...others);
    if (conflict) {
      setError(conflict);
      return;
    }
    try {
      // Register first, so a hotkey another app holds is reported and not saved
      await invoke(COMMANDS[key], { hotkey });
      setError(undefined);
      onUpdate(key, hotkey);
    } catch (e) {
      setError(`Couldn't use that hotkey: ${e}`);
    }
  };
  return { errors, set };
}

/** Settings → AI: the hotkey that changes the selected text by voice. */
export function TransformHotkey(props: Props) {
  const { errors, set } = useOptionalHotkeys(props);
  const toggle = props.settings.hotkeyMode === "toggle";
  return (
    <PasteHotkeyPicker
      label="Hotkey"
      help={
        toggle
          ? "Select text in any app, press this hotkey, say what to do (“make it shorter”, “translate to Hebrew”, “fix the grammar”), then press it again. Say it in any of your languages."
          : "Select text in any app, then hold this hotkey and say what to do: “make it shorter”, “translate to Hebrew”, “fix the grammar”. Say it in any of your languages."
      }
      value={props.settings.transformHotkey ?? ""}
      error={errors.transformHotkey}
      onChange={(v) => set("transformHotkey", v)}
    />
  );
}

/** Settings → Recording: optional hotkeys that paste the last dictation again. */
export function PasteHotkeys(props: Props) {
  const { errors, set } = useOptionalHotkeys(props);
  const settings = props.settings;
  return (
    <section aria-labelledby="more-hotkeys" className="space-y-6">
      {/* A group heading over two labelled fields: its own block, so the gap below it is real */}
      <div>
        <h3 id="more-hotkeys" className="text-sm font-medium text-zinc-100">
          More hotkeys
        </h3>
        <p className="text-xs leading-relaxed text-zinc-400 mt-1">Optional shortcuts for your last dictation.</p>
      </div>
      <PasteHotkeyPicker
        label="Paste last dictation again"
        help="Pastes your last dictation into the app you're typing in."
        value={settings.pasteLastHotkey ?? ""}
        error={errors.pasteLastHotkey}
        onChange={(v) => set("pasteLastHotkey", v)}
      />
      <PasteHotkeyPicker
        label="Paste last dictation as spoken"
        help={`Pastes your last dictation without AI changes or translation. To replace the AI version, press ${IS_MAC ? "⌘Z" : "Ctrl+Z"} first, then this hotkey.`}
        value={settings.pasteOriginalHotkey ?? ""}
        error={errors.pasteOriginalHotkey}
        onChange={(v) => set("pasteOriginalHotkey", v)}
      />
    </section>
  );
}

function PasteHotkeyPicker({
  label,
  help,
  value,
  error,
  onChange,
}: {
  label: string;
  help: string;
  value: string;
  error?: string;
  onChange: (hotkey: string) => void;
}) {
  return (
    <div>
      <HotkeyPicker label={label} emptyLabel="No hotkey" value={value} onChange={onChange} />
      <div className="flex items-start justify-between gap-4 mt-2">
        <p className={`text-xs leading-relaxed ${error ? "text-red-300" : "text-zinc-400"}`} role={error ? "alert" : undefined}>
          {error ?? help}
        </p>
        {value && (
          <button type="button" onClick={() => onChange("")} className={`text-xs text-zinc-400 hover:text-zinc-100 shrink-0 rounded ${FOCUS_RING}`}>
            Remove hotkey
          </button>
        )}
      </div>
    </div>
  );
}
