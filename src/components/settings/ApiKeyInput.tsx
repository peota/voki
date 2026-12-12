import { useId, useState } from "react";
import { IconEye, IconEyeOff } from "@tabler/icons-react";
import { openUrl } from "@tauri-apps/plugin-opener";

interface ApiKeyInputProps {
  /** The input's id (so other controls can focus it). */
  id?: string;
  value: string;
  onChange: (key: string) => void;
  label?: string;
  placeholder?: string;
  helpText?: React.ReactNode;
  /** What is known about the key: only "works" after a successful check. */
  status?: "works" | "refused";
}

export function ApiKeyInput({
  value,
  onChange,
  label = "Deepgram API key",
  placeholder = "dg-xxxxxxxxxxxxxxxxxxxxxxxx",
  helpText,
  status,
  id: idProp,
}: ApiKeyInputProps) {
  const [show, setShow] = useState(false);
  const autoId = useId();
  const id = idProp ?? autoId;

  const hasKey = value.length > 0;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label htmlFor={id} className="text-sm font-medium text-zinc-100">{label}</label>
        {hasKey &&
          (status === "works" ? (
            <span className="text-[11px] text-emerald-300 bg-emerald-500/[0.1] px-2 py-0.5 rounded-full font-medium">Works</span>
          ) : status === "refused" ? (
            <span className="text-[11px] text-red-300 bg-red-500/[0.1] px-2 py-0.5 rounded-full font-medium">Key refused</span>
          ) : (
            <span className="text-[11px] text-zinc-300 bg-white/[0.06] px-2 py-0.5 rounded-full font-medium">Saved</span>
          ))}
      </div>
      <div className="relative">
        <input
          id={id}
          type={show ? "text" : "password"}
          spellCheck={false}
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="w-full h-10 px-3 pr-11 rounded-lg border border-white/[0.08] bg-dark-surface text-sm text-white placeholder:text-zinc-400 outline-none hover:border-white/[0.16] focus-visible:border-accent/60 focus-visible:ring-2 focus-visible:ring-accent/25 transition-colors font-mono"
        />
        <button
          type="button"
          onClick={() => setShow(!show)}
          aria-label={show ? "Hide key" : "Show key"}
          title={show ? "Hide key" : "Show key"}
          className="absolute right-1 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70"
        >
          {show ? <IconEyeOff className="w-[18px] h-[18px]" /> : <IconEye className="w-[18px] h-[18px]" />}
        </button>
      </div>
      {helpText !== undefined ? (
        helpText && <p className="text-xs text-zinc-400 leading-relaxed">{helpText}</p>
      ) : (
        <p className="text-xs text-zinc-400 leading-relaxed">
          Get a free API key at{" "}
          <a
            href="#"
            onClick={(e) => { e.preventDefault(); openUrl("https://console.deepgram.com/api-keys"); }}
            className="text-accent-light underline underline-offset-2 decoration-accent-light/40 hover:decoration-accent-light cursor-pointer"
          >console.deepgram.com</a>
          . Required for cloud speech-to-text.
        </p>
      )}
    </div>
  );
}
