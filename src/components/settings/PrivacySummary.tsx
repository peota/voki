import { IconCloudDownload, IconCloudUpload, IconDeviceDesktop, IconKey, IconShieldCheck } from "@tabler/icons-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AppSettings } from "../../stores/appStore";
import { dataFlows, privacyVerdict, type DataFlow } from "../../lib/privacy";

const FOCUS_RING = "outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70";
const LINK = `rounded text-xs text-zinc-300 underline decoration-white/25 underline-offset-2 hover:text-white hover:decoration-white/60 ${FOCUS_RING}`;

const TAB_NAME = { speech: "Speech", ai: "AI" } as const;

function FlowIcon({ f }: { f: DataFlow }) {
  const Icon = f.leaves ? IconCloudUpload : f.id === "keys" ? IconKey : f.downloadsOnly ? IconCloudDownload : IconDeviceDesktop;
  return <Icon aria-hidden className={`w-4 h-4 mt-0.5 shrink-0 ${f.leaves ? "text-amber-300" : "text-zinc-500"}`} />;
}

/** About → What leaves your computer: a verdict, then each connection, for the current settings. */
export function PrivacySummary({
  settings,
  mac,
  autoCheck,
  onOpenTab,
}: {
  settings: AppSettings;
  mac: boolean;
  autoCheck: boolean;
  onOpenTab: (tab: "speech" | "ai") => void;
}) {
  const flows = dataFlows(settings, { mac, autoCheck });
  const verdict = privacyVerdict(flows);
  return (
    <section aria-labelledby="privacy-heading">
      <h2 id="privacy-heading" className="text-sm font-medium text-zinc-100">
        What leaves your computer
      </h2>
      <p className="text-xs leading-relaxed text-zinc-400 mt-1">
        Based on your current settings. No account, no analytics, no tracking. Your history and saved audio clips are stored only on this
        computer.
      </p>
      <p
        className={`mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-[13px] ${
          verdict.leaves ? "border-amber-400/25 bg-amber-400/[0.06] text-amber-100" : "border-white/[0.08] bg-white/[0.03] text-zinc-100"
        }`}
      >
        {verdict.leaves ? (
          <IconCloudUpload aria-hidden className="w-4 h-4 mt-0.5 shrink-0 text-amber-300" />
        ) : (
          <IconShieldCheck aria-hidden className="w-4 h-4 mt-0.5 shrink-0 text-accent-light" />
        )}
        {verdict.text}
      </p>
      <ul className="mt-4 space-y-3.5">
        {flows.map((f) => (
          <li key={f.id} className="flex gap-3">
            <FlowIcon f={f} />
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-zinc-100">
                {f.title}
                {f.leaves && (
                  <span className="rounded px-1.5 py-px text-[11px] font-medium leading-4 text-amber-200 bg-amber-400/[0.12]">
                    Leaves this computer
                  </span>
                )}
              </p>
              <p className="text-xs leading-relaxed text-zinc-400 mt-0.5">{f.detail}</p>
              {(f.policy || f.tab) && (
                <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                  {f.policy && (
                    <button type="button" onClick={() => openUrl(f.policy!.url)} className={LINK}>
                      {f.policy.label}
                    </button>
                  )}
                  {f.tab && (
                    <button type="button" onClick={() => onOpenTab(f.tab!)} className={LINK}>
                      Change in {TAB_NAME[f.tab]}
                    </button>
                  )}
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
