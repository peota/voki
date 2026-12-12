import { useState, useCallback, useRef, useEffect } from "react";

interface HotkeyPickerProps {
  value: string;
  onChange: (hotkey: string) => void;
  label?: string;
  /** Shown instead of keycaps when there's no hotkey (value ""). */
  emptyLabel?: string;
  /** A shorter field, for the tour. */
  compact?: boolean;
  /** The label is drawn by the caller (label and description above); kept for screen readers. */
  hideLabel?: boolean;
  /** Draw the keys with macOS symbols (⌃ ⌥ ⇧ ⌘). */
  mac?: boolean;
}

const MODIFIERS = ["Control", "Alt", "Shift", "Meta"];

/** macOS key symbols, for `Keycaps mac`. */
const MAC_KEYS: Record<string, string> = { Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Cmd: "⌘", Super: "⌘" };

/** One keycap per key of a "Ctrl+Shift+Space" style hotkey. `mac` draws the modifiers as ⌃ ⌥ ⇧ ⌘. */
export function Keycaps({ hotkey, mac = false }: { hotkey: string; mac?: boolean }) {
  return (
    <span className="flex items-center gap-1">
      {hotkey.split("+").map((part) => (
        <kbd
          key={part}
          className="inline-flex items-center justify-center h-7 min-w-7 px-2 rounded-md bg-white/[0.07] border border-white/[0.1] border-b-white/[0.04] shadow-[0_1px_0_rgba(0,0,0,0.5)] text-xs font-medium font-sans text-zinc-100"
        >
          {mac ? (MAC_KEYS[part] ?? part) : part}
        </kbd>
      ))}
    </span>
  );
}

export function HotkeyPicker({
  value,
  onChange,
  label = "Push-to-talk hotkey",
  emptyLabel = "Not set",
  compact = false,
  hideLabel = false,
  mac = false,
}: HotkeyPickerProps) {
  const [isCapturing, setIsCapturing] = useState(false);
  const [held, setHeld] = useState<string[]>([]);
  const captureRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isCapturing) captureRef.current?.focus();
    else setHeld([]);
  }, [isCapturing]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      // Escape alone cancels; it's never a useful push-to-talk key.
      if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        setIsCapturing(false);
        return;
      }

      const parts: string[] = [];
      if (e.ctrlKey) parts.push("Ctrl");
      if (e.altKey) parts.push("Alt");
      if (e.shiftKey) parts.push("Shift");

      if (MODIFIERS.includes(e.key)) {
        // Show the modifiers held so far while waiting for the main key
        setHeld(parts);
        return;
      }
      parts.push(e.key === " " ? "Space" : e.key.charAt(0).toUpperCase() + e.key.slice(1));
      onChange(parts.join("+"));
      setIsCapturing(false);
    },
    [onChange],
  );

  const handleKeyUp = useCallback((e: React.KeyboardEvent) => {
    const parts: string[] = [];
    if (e.ctrlKey) parts.push("Ctrl");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");
    setHeld(parts);
  }, []);

  const field = `w-full ${compact ? "h-11 px-3 rounded-lg" : "h-14 px-4 rounded-xl"} flex items-center justify-between gap-3 border text-sm transition-colors`;

  return (
    <div>
      <label className={hideLabel ? "sr-only" : "text-sm font-medium text-zinc-100 mb-2 block"}>{label}</label>
      {isCapturing ? (
        <div
          ref={captureRef}
          tabIndex={0}
          role="textbox"
          aria-label="Press the new shortcut, or Escape to cancel"
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
          onBlur={() => setIsCapturing(false)}
          className={`${field} border-accent bg-accent/[0.08] outline-none cursor-default`}
        >
          {held.length > 0 ? (
            <Keycaps hotkey={held.join("+")} mac={mac} />
          ) : (
            <span className="text-accent-light">Press the new shortcut…</span>
          )}
          <span className="text-xs text-zinc-400">Esc to cancel</span>
        </div>
      ) : (
        <button
          type="button"
          aria-label={`${label}: ${value || emptyLabel}. ${value ? "Change" : "Set"}`}
          onClick={() => setIsCapturing(true)}
          className={`${field} border-white/[0.08] bg-dark-surface hover:border-white/[0.16] hover:bg-white/[0.02] outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70 group`}
        >
          {value ? <Keycaps hotkey={value} mac={mac} /> : <span className="text-zinc-400">{emptyLabel}</span>}
          <span className="text-xs text-zinc-400 group-hover:text-zinc-200 transition-colors">
            {value ? "Change" : "Set"}
          </span>
        </button>
      )}
    </div>
  );
}
