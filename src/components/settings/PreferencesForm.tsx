import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import type { OverlayTheme, SttEngine, Theme } from "../../stores/appStore";
import { log } from "../../lib/logger";
import { invoke } from "@tauri-apps/api/core";
import { normalizeLabel, resolveWebviewDevice, SYSTEM_DEFAULT_MIC, type MicrophoneChoice, type NativeInputDevice } from "../../lib/mic";
import { OVERLAY_EFFECTS, syntheticLevel, type Palette, type SpecialEffect } from "../../lib/special";
import { COLORS, paletteFor } from "../../lib/colors";
import { useSpecialCanvas } from "../../hooks/useSpecialCanvas";
import { IconCheck, IconCloud, IconDeviceLaptop } from "@tabler/icons-react";

export function Toggle({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: React.ReactNode;
  description: string;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-6">
      <div>
        <label htmlFor={id} className="text-sm font-medium text-zinc-100 cursor-pointer">
          {label}
        </label>
        <p id={`${id}-desc`} className="text-xs leading-relaxed text-zinc-400 mt-1">
          {description}
        </p>
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={`${id}-desc`}
        onClick={() => onChange(!checked)}
        className={`toggle-track flex-shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70 focus-visible:ring-offset-2 focus-visible:ring-offset-dark-base ${
          checked ? "bg-accent" : "bg-zinc-700 hover:bg-zinc-600"
        }`}
      >
        <span className="toggle-thumb" />
      </button>
    </div>
  );
}

export function Select({
  label,
  description,
  value,
  onChange,
  options,
  compact = false,
}: {
  label: string;
  description?: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string; group?: string }[];
  /** Label for screen readers only, a smaller box, and the description under it. */
  compact?: boolean;
}) {
  const id = useId();
  const groups = [...new Set(options.map((o) => o.group ?? ""))];
  const optionList = (list: typeof options) =>
    list.map((opt) => (
      <option key={opt.value} value={opt.value}>
        {opt.label}
      </option>
    ));
  const desc = description && (
    <p id={`${id}-desc`} className={`text-xs leading-relaxed text-zinc-400 ${compact ? "mt-1.5" : "mt-1"}`}>
      {description}
    </p>
  );
  return (
    <div>
      <label htmlFor={id} className={compact ? "sr-only" : "text-sm font-medium text-zinc-100 block"}>{label}</label>
      {!compact && desc}
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={description ? `${id}-desc` : undefined}
        className={compact ? SELECT_CLASS.replace("h-10", "h-9") : `${SELECT_CLASS} mt-2`}
      >
        {groups.length > 1
          ? groups.map((g) => (
              <optgroup key={g} label={g}>
                {optionList(options.filter((o) => (o.group ?? "") === g))}
              </optgroup>
            ))
          : optionList(options)}
      </select>
      {compact && desc}
    </div>
  );
}

const SELECT_CLASS =
  "w-full h-10 px-3 rounded-lg border border-white/[0.08] bg-dark-surface text-sm text-white outline-none hover:border-white/[0.16] focus-visible:border-accent/60 focus-visible:ring-2 focus-visible:ring-accent/25 transition-colors cursor-pointer";

/** The id of the Field description around a control, for its aria-describedby. */
/** The id of the description a Field gives its control (Segmented reads it). */
export const FieldDescription = createContext<string | undefined>(undefined);

/**
 * Label, then what it means, then the control (the order everywhere in Settings;
 * how-to help and status go under the control). `reserveLines` keeps room for a
 * description that changes with the choice, so the control doesn't jump.
 */
export function Field({
  label,
  description,
  reserveLines,
  children,
}: {
  label: string;
  description?: React.ReactNode;
  reserveLines?: number;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <div>
      <p className="text-sm font-medium text-zinc-100">{label}</p>
      {description && (
        <p
          id={`${id}-desc`}
          className="text-xs leading-relaxed text-zinc-400 mt-1"
          style={reserveLines ? { minHeight: `${reserveLines * 1.625}em` } : undefined}
        >
          {description}
        </p>
      )}
      <div className="mt-2">
        <FieldDescription.Provider value={description ? `${id}-desc` : undefined}>{children}</FieldDescription.Provider>
      </div>
    </div>
  );
}

/** Two-to-four option single choice, rendered as one segmented control. */
export function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  /** `note`: a few muted words after the label ("needs AI"), read with it. */
  options: { value: T; label: string; note?: string }[];
}) {
  const describedBy = useContext(FieldDescription);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  // Radio group keyboard pattern: one tab stop, arrow keys move and select
  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl" && (e.key === "ArrowRight" || e.key === "ArrowLeft");
    const next = (i + (rtl ? -step : step) + options.length) % options.length;
    onChange(options[next].value);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-describedby={describedBy}
      className="flex h-10 p-1 gap-1 rounded-lg border border-white/[0.08] bg-dark-surface"
    >
      {options.map((opt, i) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected || (!options.some((o) => o.value === value) && i === 0) ? 0 : -1}
            onKeyDown={(e) => onKeyDown(e, i)}
            onClick={() => onChange(opt.value)}
            className={`flex-1 rounded-md text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70 ${
              selected
                ? "bg-accent/[0.18] text-white ring-1 ring-inset ring-accent/40"
                : "text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]"
            }`}
          >
            {opt.label}
            {opt.note && <span className="ml-1.5 text-xs font-normal text-zinc-400">{opt.note}</span>}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The microphone picker. Lists native devices (the ids the local engine records
 * from) and records the matching WebView device for the cloud engine. Devices
 * that share a name are numbered so they can be told apart.
 */
export function AudioDeviceSelect({
  value,
  onChange,
  compact = false,
}: {
  value: MicrophoneChoice;
  onChange: (choice: MicrophoneChoice) => void;
  /** Just the box (for a fix panel): no visible label, and only a warning under it. */
  compact?: boolean;
}) {
  const [devices, setDevices] = useState<NativeInputDevice[]>([]);
  const [webviewDevices, setWebviewDevices] = useState<{ deviceId: string; label: string }[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function enumerate() {
      try {
        // Ask for mic permission first so the WebView reveals device names
        await navigator.mediaDevices
          .getUserMedia({ audio: true })
          .then((stream) => stream.getTracks().forEach((t) => t.stop()))
          .catch((err) => log.warn("PreferencesForm", "Mic permission not granted:", err));
        const all = await navigator.mediaDevices.enumerateDevices();
        setWebviewDevices(all.filter((d) => d.kind === "audioinput").map((d) => ({ deviceId: d.deviceId, label: d.label })));
        setDevices(await invoke<NativeInputDevice[]>("list_input_devices"));
      } catch (err) {
        log.error("PreferencesForm", "Failed to enumerate audio devices:", err);
      } finally {
        setLoading(false);
      }
    }
    enumerate();
  }, []);

  if (loading) {
    if (compact) {
      return (
        <div className="w-full h-9 px-3 flex items-center rounded-lg border border-white/[0.08] bg-dark-surface text-[13px] text-zinc-400">
          Loading microphones…
        </div>
      );
    }
    return (
      <div>
        <p className="text-sm font-medium text-zinc-100 mb-2">Microphone</p>
        <div className="w-full h-10 px-3 flex items-center rounded-lg border border-white/[0.08] bg-dark-surface text-sm text-zinc-400">
          Loading microphones…
        </div>
      </div>
    );
  }

  // Number devices that share a name: "USB Mic (1)", "USB Mic (2)"
  const nameCount = new Map<string, number>();
  for (const d of devices) nameCount.set(normalizeLabel(d.label), (nameCount.get(normalizeLabel(d.label)) ?? 0) + 1);
  const seen = new Map<string, number>();
  const options = devices.map((d) => {
    const key = normalizeLabel(d.label);
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return { value: d.id, label: (nameCount.get(key) ?? 0) > 1 ? `${d.label} (${n})` : d.label };
  });

  const UNAVAILABLE = "__unavailable";
  const chosen = value.id || value.label || value.webviewId;
  let selected = "";
  const DEFAULT_HINT = "Select which microphone to use for recording";
  let hint = DEFAULT_HINT;
  if (chosen) {
    if (value.id && devices.some((d) => d.id === value.id)) {
      selected = value.id;
    } else {
      const byName = devices.filter((d) => value.label && normalizeLabel(d.label) === normalizeLabel(value.label));
      if (byName.length === 1) {
        selected = byName[0].id;
      } else {
        selected = UNAVAILABLE;
        options.push({ value: UNAVAILABLE, label: `${value.label || "Previous microphone"} (unavailable)` });
        hint =
          byName.length > 1
            ? `${byName.length} microphones are named "${value.label}". Choose one again; until then Voki uses the default.`
            : "This microphone isn't connected. Voki uses the system default until it's back.";
      }
    }
  }

  const select = (id: string) => {
    if (id === UNAVAILABLE) return;
    const device = devices.find((d) => d.id === id);
    if (!device) {
      onChange(SYSTEM_DEFAULT_MIC);
      return;
    }
    const webviewId = resolveWebviewDevice(webviewDevices, { label: device.label, webviewId: "" }).deviceId ?? "";
    onChange({ id: device.id, label: device.label, webviewId });
  };

  return (
    <Select
      label="Microphone"
      description={compact && hint === DEFAULT_HINT ? undefined : hint}
      compact={compact}
      value={selected}
      onChange={select}
      options={[{ value: "", label: "System default" }, ...options]}
    />
  );
}

const THEME_CHOICES: { id: OverlayTheme; name: string }[] = [
  { id: "equalizer", name: "Equalizer" },
  { id: "livewire", name: "Live Wire" },
  { id: "awakened", name: "Awakened" },
  { id: "mangaeye", name: "Manga Eye" },
  { id: "particleglobe", name: "Particle Globe" },
  { id: "kicharge", name: "Ki Charge" },
];

const cardClass = (selected: boolean) =>
  `theme-card group relative h-[92px] rounded-xl border text-left overflow-hidden transition-[border-color,box-shadow] duration-200 outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-dark-base ${
    selected ? "" : "border-white/[0.07] hover:border-white/[0.16]"
  }`;
const cardStyle = (pal: Palette, selected: boolean): React.CSSProperties => ({
  background: `radial-gradient(130% 95% at 50% 125%, ${pal.accent}${selected ? "40" : "2e"}, transparent 70%), #0f0f12`,
  ...(selected ? { borderColor: `${pal.accent}b3`, boxShadow: `0 0 0 1px ${pal.accent}66` } : {}),
  ["--tw-ring-color" as string]: pal.light,
});
// The pill as the overlay draws it: a solid stroke in the theme color
const pillStyle = (pal: Palette): React.CSSProperties => ({
  background: "rgba(20, 20, 32, 0.94)",
  border: `1.5px solid ${pal.accent}`,
  boxShadow: "0 4px 12px rgba(0,0,0,.45)",
});
const PILL_CLASS = "absolute left-1/2 top-[16px] -translate-x-1/2 flex items-center justify-center h-8 px-3.5 rounded-full";

// Bar heights (px) of the mini equalizer; negative delays freeze each bar at a
// different phase so the resting pill already looks like speech.
const WAVE = [6, 10, 16, 9, 18, 12, 7, 14, 8];

function EqualizerPill({ pal }: { pal: Palette }) {
  return (
    <span className={PILL_CLASS} style={pillStyle(pal)}>
      <span className="flex items-center gap-[2.5px] h-[18px]" aria-hidden="true">
        {WAVE.map((h, i) => (
          <span
            key={i}
            className="eq-bar block w-[2px] rounded-full"
            style={{
              height: h,
              background: `linear-gradient(to top, ${pal.light} 35%, ${pal.alt ?? pal.light})`,
              animationDelay: `${-(i * 0.13 + (h % 5) * 0.07)}s`,
              animationDuration: `${0.7 + (i % 3) * 0.12}s`,
            }}
          />
        ))}
      </span>
    </span>
  );
}

/** A pill running an overlay effect: still at rest, live (with a lively stand-in voice) when active. */
function EffectPill({ effect, pal, live }: { effect: SpecialEffect; pal: Palette; live: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const slotRef = useRef<HTMLSpanElement>(null);
  useSpecialCanvas({
    canvasRef,
    slotRef,
    effect,
    palette: pal,
    mode: live ? "live" : "still",
    level: (now) => Math.min(1, 0.2 + syntheticLevel(now) * 0.95),
  });
  return (
    <>
      <span className={PILL_CLASS} style={pillStyle(pal)}>
        <span ref={slotRef} aria-hidden="true" className="block" style={{ width: effect.slotWidth, height: 22 }} />
      </span>
      <canvas ref={canvasRef} aria-hidden="true" className="absolute inset-0 w-full h-full pointer-events-none" />
    </>
  );
}

/** A panel theme drawn across the card, the way it replaces the pill in the overlay. */
function PanelPreview({ effect, pal, live }: { effect: SpecialEffect; pal: Palette; live: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useSpecialCanvas({
    canvasRef,
    effect,
    palette: pal,
    mode: live ? "live" : "still",
    level: (now) => Math.min(1, 0.2 + syntheticLevel(now) * 0.95),
  });
  return <canvas ref={canvasRef} aria-hidden="true" className="absolute inset-x-1 top-0.5 bottom-7 w-[calc(100%-0.5rem)] h-[calc(100%-1.875rem)] pointer-events-none" />;
}

function ThemeCard({
  id,
  name,
  pal,
  selected,
  speaking,
  onSelect,
}: {
  id: OverlayTheme;
  name: string;
  pal: Palette;
  selected: boolean;
  speaking: boolean;
  onSelect: () => void;
}) {
  const effect = OVERLAY_EFFECTS[id];
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-speaking={speaking}
      onClick={onSelect}
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
      onFocus={(e) => setFocused(e.currentTarget.matches(":focus-visible"))}
      onBlur={() => setFocused(false)}
      className={cardClass(selected)}
      style={cardStyle(pal, selected)}
    >
      {effect?.panel ? (
        <PanelPreview effect={effect} pal={pal} live={pointed || focused || speaking} />
      ) : effect ? (
        <EffectPill effect={effect} pal={pal} live={pointed || focused || speaking} />
      ) : (
        <EqualizerPill pal={pal} />
      )}
      <span className="absolute left-3 right-3 bottom-2.5 flex items-center justify-between">
        <span className={`text-xs font-medium transition-colors ${selected ? "text-white" : "text-zinc-300 group-hover:text-zinc-100"}`}>
          {name}
        </span>
        {selected && (
          <span className="w-4 h-4 rounded-full grid place-items-center" style={{ backgroundColor: pal.light }}>
            <IconCheck className="w-[11px] h-[11px] text-zinc-950" stroke={3.5} />
          </span>
        )}
      </span>
    </button>
  );
}

/**
 * What the recording pill shows, each card previewing it in the current color.
 * Pointing at a card plays it; choosing one keeps it playing for a moment as
 * confirmation.
 */
export function OverlayThemePicker({
  value,
  color,
  onChange,
}: {
  value: OverlayTheme;
  color: Theme;
  onChange: (t: OverlayTheme) => void;
}) {
  const [speaking, setSpeaking] = useState<OverlayTheme | null>(null);
  useEffect(() => {
    if (!speaking) return;
    const t = setTimeout(() => setSpeaking(null), 1400);
    return () => clearTimeout(t);
  }, [speaking]);
  const pal = paletteFor(color);

  return (
    <div>
      <p id="theme-label" className="text-sm font-medium text-zinc-100 mb-3">Theme</p>
      <div role="radiogroup" aria-labelledby="theme-label" className="grid grid-cols-2 gap-2.5">
        {THEME_CHOICES.map((t) => (
          <ThemeCard
            key={t.id}
            id={t.id}
            name={t.name}
            pal={pal}
            selected={value === t.id}
            speaking={speaking === t.id}
            onSelect={() => {
              onChange(t.id);
              setSpeaking(t.id);
            }}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * The color, as a spectrum of glossy slats: the chosen one widens and names
 * itself, with a sheen sweeping across it when picked. Styles in globals.css.
 */
export function ColorPicker({ value, onChange }: { value: Theme; onChange: (c: Theme) => void }) {
  return (
    <div>
      <p id="color-label" className="text-sm font-medium text-zinc-100 mb-3">Color</p>
      <div role="radiogroup" aria-labelledby="color-label" className="flex gap-1.5 h-11">
        {COLORS.map((c) => {
          const selected = value === c.id;
          return (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={c.name}
              title={selected ? undefined : c.name}
              onClick={() => onChange(c.id)}
              className="color-chip"
              style={{ ["--chip-accent" as string]: c.accent, ["--chip-light" as string]: c.light, ["--chip-alt" as string]: c.alt }}
            >
              <span className="color-chip-name" aria-hidden="true">
                {c.name}
                <IconCheck className="w-3.5 h-3.5" stroke={3} />
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function EngineChoice({
  value,
  onChange,
}: {
  value: SttEngine;
  onChange: (engine: SttEngine) => void;
}) {
  const options: { value: SttEngine; title: string; detail: string; icon: React.ReactNode }[] = [
    {
      value: "local",
      title: "On this device",
      detail: "Whisper. Free, private, works offline.",
      icon: <IconDeviceLaptop className="w-[18px] h-[18px]" />,
    },
    {
      value: "cloud",
      title: "Cloud",
      detail: "Deepgram Nova-3. Real-time, needs an API key.",
      icon: <IconCloud className="w-4 h-4" />,
    },
  ];
  return (
    <div>
      <p id="engine-label" className="text-sm font-medium text-zinc-100 mb-2">Transcription</p>
      <div role="radiogroup" aria-labelledby="engine-label" className="grid grid-cols-2 gap-2">
        {options.map((o) => {
          const selected = value === o.value;
          return (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(o.value)}
              className={`flex flex-col items-start gap-1 px-4 py-3 rounded-xl border text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70 ${
                selected
                  ? "border-accent/50 bg-accent/[0.1]"
                  : "border-white/[0.08] bg-dark-surface hover:border-white/[0.16]"
              }`}
            >
              <span className={`flex items-center gap-2 text-[13px] font-medium ${selected ? "text-white" : "text-zinc-200"}`}>
                <span className={selected ? "text-accent-light" : "text-zinc-500"}>{o.icon}</span>
                {o.title}
              </span>
              <span className="text-xs leading-relaxed text-zinc-400">{o.detail}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
