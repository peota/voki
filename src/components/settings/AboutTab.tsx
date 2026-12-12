import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { IconBug, IconCheck, IconChevronDown, IconCompass, IconCopy, IconDownload, IconExternalLink, IconMicrophone, IconRefresh, IconX } from "@tabler/icons-react";
import licenseText from "../../../LICENSE?raw";
import type { AppSettings } from "../../stores/appStore";
import type { useUpdater } from "../../hooks/useUpdater";
import { parseNotes, whenChecked } from "../../lib/updates";
import { languageList } from "../../lib/languages";
import { AppIcon } from "../AppIcon";
import { Toggle } from "./PreferencesForm";
import { PrivacySummary } from "./PrivacySummary";
import { checkName } from "../tour/TestDictation";

export const RELEASES_URL = "https://github.com/peota/voki-releases/releases";
const ISSUES_URL = "https://github.com/peota/voki-releases/issues/new";
const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);

const FOCUS_RING = "outline-none focus-visible:ring-2 focus-visible:ring-accent-light/70";
const SECONDARY = `h-8 shrink-0 inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-white/[0.08] text-zinc-200 hover:bg-white/[0.06] hover:border-white/[0.16] transition-colors aria-disabled:opacity-60 aria-disabled:pointer-events-none ${FOCUS_RING}`;
const PRIMARY = `h-8 shrink-0 inline-flex items-center gap-1.5 px-3.5 rounded-lg text-xs font-semibold bg-accent-light text-zinc-950 hover:bg-white transition-colors ${FOCUS_RING}`;
const SPINNER = "w-3.5 h-3.5 rounded-full border-2 border-zinc-600 border-t-zinc-200 animate-spin";

type Updater = ReturnType<typeof useUpdater>;

function Divider() {
  return <hr className="my-7 border-0 h-px bg-white/[0.06]" />;
}

/** GitHub release notes (markdown) as a short, safe list: headings, items, bold and links. */
export function ReleaseNotes({ notes, className = "" }: { notes: string; className?: string }) {
  const blocks = parseNotes(notes);
  return (
    <div className={`space-y-1 text-xs leading-relaxed text-zinc-300 ${className}`}>
      {blocks.map((b, i) => {
        const parts = b.parts.map((p, j) =>
          p.href ? (
            <button key={j} type="button" onClick={() => openUrl(p.href!)} className={`rounded underline decoration-white/30 underline-offset-2 hover:text-white ${FOCUS_RING}`}>
              {p.text}
            </button>
          ) : p.bold ? (
            <strong key={j} className="font-semibold text-zinc-100">
              {p.text}
            </strong>
          ) : (
            <span key={j}>{p.text}</span>
          ),
        );
        if (b.kind === "heading") return <p key={i} className="pt-1 font-medium text-zinc-100">{parts}</p>;
        if (b.kind === "item")
          return (
            <p key={i} className="flex gap-2">
              <span aria-hidden className="mt-[7px] w-1 h-1 rounded-full bg-zinc-500 shrink-0" />
              <span>{parts}</span>
            </p>
          );
        return <p key={i}>{parts}</p>;
      })}
    </div>
  );
}

/**
 * The one-time "Updated to vX" note at the top of Settings after an update.
 * With onTour (only while the tour hasn't been seen) it offers the tour; nothing opens it by itself.
 */
export function UpdatedBanner({ updater, onTour }: { updater: Updater; onTour?: () => void }) {
  const done = updater.justUpdated;
  if (!done) return null;
  return (
    <div role="status" className="mb-6 rounded-lg border border-accent/25 bg-accent/[0.07] px-3.5 py-3">
      <div className="flex items-start gap-2.5">
        <IconCheck size={15} className="mt-0.5 shrink-0 text-accent-light" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-zinc-100">
            Updated to version {done.version}
            {done.from && <span className="font-normal text-zinc-400"> (from {done.from})</span>}
          </p>
          {done.notes && <ReleaseNotes notes={done.notes} className="mt-1.5 max-h-28 overflow-hidden [mask-image:linear-gradient(to_bottom,black_75%,transparent)]" />}
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            {onTour && (
              <button type="button" onClick={onTour} className={SECONDARY}>
                <IconCompass className="w-4 h-4" /> Take the tour
              </button>
            )}
            <button
              type="button"
              onClick={() => openUrl(`${RELEASES_URL}/tag/v${done.version}`)}
              className={`inline-flex items-center gap-1 rounded text-xs text-accent-light hover:text-white ${FOCUS_RING}`}
            >
              See all changes <IconExternalLink className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={updater.dismissJustUpdated}
          aria-label="Dismiss"
          className={`w-6 h-6 -mr-1 -mt-0.5 flex items-center justify-center rounded text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08] ${FOCUS_RING}`}
        >
          <IconX size={14} />
        </button>
      </div>
    </div>
  );
}

function mb(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

/** A download bar; indeterminate when the size isn't known. */
function DownloadBar({ updater, label }: { updater: Updater; label: string }) {
  const pct = updater.downloadProgress;
  return (
    <div className="mt-4 flex items-center gap-3">
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
        aria-valuetext={pct === null ? `${mb(updater.downloadedBytes)} downloaded` : undefined}
        className="relative flex-1 h-1.5 rounded-full bg-white/[0.06] overflow-hidden"
      >
        {pct === null ? (
          <div className="absolute inset-y-0 w-1/3 rounded-full bg-accent-light animate-[indeterminate_1.4s_ease-in-out_infinite]" />
        ) : (
          <div className="h-full rounded-full bg-accent-light transition-[width] duration-300" style={{ width: `${pct}%` }} />
        )}
      </div>
      <span className="text-xs text-zinc-300 tabular-nums min-w-9 text-right">{pct === null ? mb(updater.downloadedBytes) : `${pct}%`}</span>
    </div>
  );
}

/** Version, update state and the one action that fits it. */
function UpdateSection({ updater, autoCheck }: { updater: Updater; autoCheck: boolean }) {
  const { status, currentVersion, newVersion, releaseNotes, error, lastCheck, installAtStart } = updater;

  let line: React.ReactNode;
  if (status === "checking") line = "Checking for updates…";
  else if (status === "available") line = installAtStart ? `Version ${newVersion} installs the next time Voki starts.` : `Version ${newVersion} is ready to install.`;
  else if (status === "downloading") line = `Downloading version ${newVersion}…`;
  else if (status === "waiting") line = "Downloaded. It installs as soon as your dictation finishes.";
  else if (status === "installing") line = "Installing. Voki will restart.";
  else if (status === "error") line = <span className="text-red-300">{error || "Something went wrong with the update."}</span>;
  else if (lastCheck?.ok)
    line = (
      <span className="inline-flex items-center gap-1">
        <IconCheck aria-hidden className="w-3.5 h-3.5 text-accent-light" /> Up to date · checked {whenChecked(lastCheck.at)}
      </span>
    );
  else if (lastCheck) line = `Couldn't reach the update server ${whenChecked(lastCheck.at)}.${autoCheck ? " Voki will try again later." : ""}`;
  else line = autoCheck ? "Voki checks for updates when it starts and every few hours." : "Automatic checks are off.";

  // One button element in one place, so keyboard focus survives each state change
  const busy = status === "checking" || status === "installing";
  const main =
    status === "available" ? (
      <button key="main" type="button" onClick={updater.downloadAndInstall} className={`${PRIMARY} order-2`}>
        <IconDownload className="w-4 h-4" /> Install and restart
      </button>
    ) : status === "downloading" || status === "waiting" ? (
      <button key="main" type="button" onClick={updater.cancelDownload} className={`${SECONDARY} order-2`}>
        <IconX className="w-4 h-4" /> Cancel
      </button>
    ) : (
      <button
        key="main"
        type="button"
        aria-disabled={busy || undefined}
        onClick={() => !busy && updater.checkForUpdate()}
        className={`${SECONDARY} order-2`}
      >
        {busy ? <span aria-hidden className={SPINNER} /> : <IconRefresh className="w-4 h-4" />}
        {status === "checking" ? "Checking…" : status === "installing" ? "Installing…" : status === "error" ? "Try again" : "Check for updates"}
      </button>
    );
  const extra =
    status === "available" ? (
      <button type="button" onClick={() => updater.setInstallAtStart(!installAtStart)} className={`${SECONDARY} order-1`}>
        {installAtStart ? "Don't wait, install from here" : "Install next time Voki starts"}
      </button>
    ) : status === "error" ? (
      <button type="button" onClick={() => openUrl(`${RELEASES_URL}/latest`)} className={`${SECONDARY} order-1`}>
        <IconExternalLink className="w-4 h-4" /> Open releases page
      </button>
    ) : null;

  return (
    <section aria-labelledby="version-heading">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-3">
        <AppIcon size={40} />
        <div className="min-w-[12rem] flex-1" aria-live="polite">
          <h2 id="version-heading" className="text-sm font-medium text-zinc-100">
            Voki <span className="tabular-nums">{currentVersion || "…"}</span>
            {IS_MAC && <span className="ml-2 rounded px-1.5 py-px text-[11px] font-medium text-amber-200 bg-amber-400/[0.12]">macOS beta</span>}
          </h2>
          <p className="text-xs text-zinc-400 mt-0.5">{line}</p>
        </div>
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          {main}
          {extra}
        </div>
      </div>

      {(status === "downloading" || status === "waiting") && <DownloadBar updater={updater} label={`Downloading version ${newVersion}`} />}

      {status === "available" && releaseNotes && (
        <div className="mt-4 rounded-xl border border-white/[0.08] bg-dark-surface px-4 py-3">
          <p className="text-xs font-medium text-zinc-100 mb-1.5">What's new in {newVersion}</p>
          <ReleaseNotes notes={releaseNotes} />
        </div>
      )}
    </section>
  );
}

/** Version, platform and setup, for a bug report. No keys, no dictations. */
function versionInfo(version: string, s: AppSettings): string {
  const engine = s.sttEngine === "cloud" ? "Cloud (Deepgram)" : `On this device (Whisper ${s.whisperModel || "small"})`;
  const ai = s.aiMode === "literal" && !s.translationEnabled ? "off" : `${s.aiMode}${s.translationEnabled ? `, translate to ${s.targetLanguage}` : ""} via ${s.aiProvider.preset}`;
  return [
    `Voki ${version}`,
    `System: ${navigator.userAgent.match(/\(([^)]+)\)/)?.[1] ?? navigator.platform}`,
    `Speech: ${engine}`,
    `Languages: ${languageList(s.languages ?? [s.language], "and")} (${s.languageMode})`,
    `AI: ${ai}`,
    `Auto-paste: ${s.autoPaste ? "on" : "off"} · Hotkey: ${s.hotkey} (${s.hotkeyMode})`,
  ].join("\n");
}

/** The last test dictation's result: amber while a part failed, nothing if never run. */
function LastTest({ check, onTest }: { check: AppSettings["dictationCheck"]; onTest: () => void }) {
  if (!check) return null;
  if (check.failed)
    return (
      <p className="mt-2.5 text-xs text-amber-300">
        Last test: {checkName(check.failed)} didn't work ·{" "}
        <button type="button" onClick={onTest} className={`rounded underline decoration-amber-300/40 underline-offset-2 hover:text-amber-100 hover:decoration-amber-100/70 ${FOCUS_RING}`}>
          Test again
        </button>
      </p>
    );
  return (
    <p className="mt-2.5 inline-flex items-center gap-1 text-xs text-zinc-400">
      <IconCheck aria-hidden className="w-3.5 h-3.5 text-accent-light" /> Last test passed {whenChecked(check.at)}
    </p>
  );
}

function HelpSection({
  version,
  settings,
  onTour,
  onTest,
}: {
  version: string;
  settings: AppSettings;
  onTour: () => void;
  onTest: () => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <section aria-labelledby="help-heading">
      <h2 id="help-heading" className="text-sm font-medium text-zinc-100">
        Help and feedback
      </h2>
      <p className="text-xs leading-relaxed text-zinc-400 mt-1">
        See what Voki can do, or run one dictation to find which part isn't working: hotkey, microphone, speech to text or pasting.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={onTour} className={SECONDARY}>
          <IconCompass className="w-4 h-4" /> Take the tour
        </button>
        <button type="button" onClick={onTest} className={SECONDARY}>
          <IconMicrophone className="w-4 h-4" /> Test dictation
        </button>
      </div>
      <LastTest check={settings.dictationCheck} onTest={onTest} />
      <p className="text-xs leading-relaxed text-zinc-400 mt-5">
        Found a problem or have an idea? Tell us on GitHub, and paste your version info so we can reproduce it. It has no keys and no dictations.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => openUrl(ISSUES_URL)} className={SECONDARY}>
          <IconBug className="w-4 h-4" /> Report a problem
        </button>
        <button
          type="button"
          onClick={() => writeText(versionInfo(version, settings)).then(() => setCopied(true)).catch(() => {})}
          className={SECONDARY}
        >
          {copied ? <IconCheck className="w-4 h-4 text-accent-light" /> : <IconCopy className="w-4 h-4" />}
          <span aria-live="polite">{copied ? "Copied" : "Copy version info"}</span>
        </button>
        <button type="button" onClick={() => openUrl(RELEASES_URL)} className={SECONDARY}>
          <IconExternalLink className="w-4 h-4" /> Release history
        </button>
      </div>
    </section>
  );
}

const NOTICES: [string, string][] = [
  ["whisper.cpp (speech recognition)", "MIT"],
  ["whisper-rs", "Unlicense"],
  ["OpenAI Whisper models", "MIT"],
  ["Hebrew Turbo model by ivrit.ai", "Apache 2.0"],
  ["Tauri", "MIT or Apache 2.0"],
  ["React", "MIT"],
  ["Tabler Icons", "MIT"],
  ["Vulkan loader", "Apache 2.0"],
  ["Poppins font", "SIL Open Font License 1.1"],
  ["Yuji Boku font (Manga Eye lettering)", "SIL Open Font License 1.1"],
];

function Disclosure({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={`inline-flex items-center gap-1.5 rounded text-[13px] text-zinc-200 hover:text-white ${FOCUS_RING}`}
      >
        <IconChevronDown aria-hidden className={`w-4 h-4 text-zinc-500 transition-transform ${open ? "" : "-rotate-90"}`} />
        {label}
      </button>
      {open && <div className="mt-2 ml-5.5">{children}</div>}
    </div>
  );
}

function LegalSection() {
  return (
    <section aria-labelledby="legal-heading">
      <h2 id="legal-heading" className="text-sm font-medium text-zinc-100">
        License and notices
      </h2>
      <p className="text-xs leading-relaxed text-zinc-400 mt-1">Voki is free software under the GNU General Public License v3, built on open-source software.</p>
      <div className="mt-3 space-y-2.5">
        <Disclosure label="License (GPL-3.0)">
          <div tabIndex={0} className={`max-h-56 overflow-y-auto rounded-lg border border-white/[0.08] bg-dark-surface px-3.5 py-3 text-xs leading-relaxed text-zinc-300 whitespace-pre-wrap ${FOCUS_RING}`}>
            {licenseText.trim()}
          </div>
        </Disclosure>
        <Disclosure label="Open-source notices">
          <ul className="space-y-1 text-xs text-zinc-300">
            {NOTICES.map(([name, license]) => (
              <li key={name} className="flex justify-between gap-4">
                <span>{name}</span>
                <span className="text-zinc-400 text-right">{license}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs leading-relaxed text-zinc-400">And other open-source libraries under MIT, Apache 2.0 and similar licenses. Speech models keep their authors' licenses.</p>
        </Disclosure>
      </div>
    </section>
  );
}

export function AboutTab({
  updater,
  settings,
  onUpdate,
  onOpenTab,
  onTour,
  onTest,
}: {
  updater: Updater;
  settings: AppSettings;
  onUpdate: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
  onOpenTab: (tab: "speech" | "ai") => void;
  /** Opens the feature tour (full window). */
  onTour: () => void;
  /** Opens Test dictation (full window). */
  onTest: () => void;
}) {
  const autoCheck = settings.autoCheckUpdates !== false;
  return (
    <div>
      <UpdateSection updater={updater} autoCheck={autoCheck} />
      <div className="mt-6">
        <Toggle
          checked={autoCheck}
          onChange={(v) => onUpdate("autoCheckUpdates", v)}
          label="Check for updates automatically"
          description="When Voki starts and every few hours. Updates are signed by Voki and checked before they install."
        />
      </div>

      <Divider />
      <PrivacySummary settings={settings} mac={IS_MAC} autoCheck={autoCheck} onOpenTab={onOpenTab} />

      <Divider />
      <HelpSection version={updater.currentVersion} settings={settings} onTour={onTour} onTest={onTest} />

      <Divider />
      <LegalSection />
    </div>
  );
}

/** Shown instead of Settings when this version is below the release's minimum. */
export function BlockedScreen({ updater }: { updater: Updater }) {
  const { status, currentVersion, minVersion, error, newVersion } = updater;
  // Look for the update right away; the screen is useless without it
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (tried) return;
    setTried(true);
    if (status === "idle") void updater.checkForUpdate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const checking = status === "checking" || (status === "idle" && !tried);

  return (
    <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
      <AppIcon size={56} className="mb-5" />
      <h2 className="text-lg font-semibold text-white">Voki {currentVersion} needs an update to keep working</h2>
      <p className="text-sm leading-relaxed text-zinc-400 mt-2 max-w-sm">
        This version is no longer supported, so Voki is paused until it's updated. Your settings, history and models are kept.
      </p>

      <div className="mt-6 w-full max-w-xs flex flex-col items-center gap-3" aria-live="polite">
        {status === "available" ? (
          <button type="button" onClick={updater.downloadAndInstall} className={PRIMARY}>
            <IconDownload className="w-4 h-4" /> Update to {newVersion}
          </button>
        ) : status === "downloading" || status === "waiting" ? (
          <div className="w-full">
            <DownloadBar updater={updater} label={`Downloading version ${newVersion}`} />
          </div>
        ) : status === "installing" ? (
          <p className="text-xs text-zinc-300">Installing. Voki will restart.</p>
        ) : checking ? (
          <button type="button" aria-disabled className={SECONDARY}>
            <span aria-hidden className={SPINNER} /> Checking for the update…
          </button>
        ) : (
          <>
            <p className="text-xs text-red-300">{status === "error" ? error : "Couldn't find the update just now."}</p>
            <div className="flex flex-wrap justify-center gap-2">
              <button type="button" onClick={() => updater.checkForUpdate()} className={SECONDARY}>
                <IconRefresh className="w-4 h-4" /> Try again
              </button>
              <button type="button" onClick={() => openUrl(`${RELEASES_URL}/latest`)} className={SECONDARY}>
                <IconExternalLink className="w-4 h-4" /> Download from the website
              </button>
            </div>
          </>
        )}
      </div>

      {minVersion && (
        <p className="text-xs text-zinc-400 mt-6">
          You have {currentVersion}. The oldest supported version is {minVersion}.
        </p>
      )}
    </div>
  );
}
