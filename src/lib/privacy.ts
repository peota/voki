import type { AppSettings } from "../stores/appStore";
import { aiReady, isLocalUrl, PRESETS, providerHost } from "./enhance";

/** One connection Voki makes (or doesn't), for About → What leaves your computer. */
export interface DataFlow {
  id: "speech" | "ai" | "keys" | "models" | "updates";
  title: string;
  /** What is sent and where, for the current settings, in plain words. */
  detail: string;
  /** Leaves this computer with the current settings. */
  leaves: boolean;
  /** Only downloads from the internet; nothing of yours is sent. */
  downloadsOnly?: boolean;
  /** The receiving service's privacy policy, when data goes there. */
  policy?: { label: string; url: string };
  /** The Settings tab where this is changed. */
  tab?: "speech" | "ai";
  /** Who receives it, when it leaves ("Deepgram", "OpenAI"). */
  to?: string;
}

const DEEPGRAM_POLICY = { label: "Deepgram's privacy policy", url: "https://deepgram.com/privacy" };
const OPENAI_POLICY = { label: "OpenAI's privacy policy", url: "https://openai.com/policies/privacy-policy/" };

/** Whether any setting asks the AI provider for work. */
export function usesAi(s: Pick<AppSettings, "aiMode" | "translationEnabled" | "transformHotkey">): boolean {
  return s.aiMode !== "literal" || !!s.translationEnabled || !!s.transformHotkey;
}

/** "Ollama", "OpenAI", or the service's host for anything else. */
function serviceName(p: AppSettings["aiProvider"]): string {
  if (p.preset !== "custom" && PRESETS[p.preset]) return PRESETS[p.preset].label;
  return providerHost(p.baseUrl) ?? "your AI service";
}

/** "your dictated text, text you select… and your dictionary words", for the current settings. */
function textSent(s: AppSettings): { what: string; plural: boolean } {
  const parts: string[] = [];
  if (s.aiMode !== "literal" || s.translationEnabled) parts.push("your dictated text");
  if (s.transformHotkey) parts.push("text you select to change by voice");
  if (s.vocabulary?.length) parts.push("your dictionary words");
  if (parts.length < 2) return { what: parts[0] ?? "your text", plural: false };
  return { what: `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`, plural: true };
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** Every connection, described for the current settings. */
export function dataFlows(s: AppSettings, opts: { mac?: boolean; autoCheck?: boolean } = {}): DataFlow[] {
  const cloud = s.sttEngine === "cloud";
  const p = s.aiProvider;
  const wanted = usesAi(s);
  // The same test the dictation uses: an unset provider makes no request
  const ready = wanted && aiReady(s);
  const local = ready && isLocalUrl(p.baseUrl);
  const name = serviceName(p);
  const sent = textSent(s);
  const flows: DataFlow[] = [
    {
      id: "speech",
      title: "Your voice",
      detail: cloud
        ? `Sent to Deepgram while you dictate, because the Cloud engine is on${s.vocabulary?.length ? ", with your dictionary words" : ""}.`
        : "Turned into text on this computer. It never leaves it.",
      leaves: cloud,
      policy: cloud ? DEEPGRAM_POLICY : undefined,
      tab: "speech",
      to: cloud ? "Deepgram" : undefined,
    },
    {
      id: "ai",
      title: "Your text",
      detail: !wanted
        ? "No AI features are on, so your text stays here."
        : !ready
          ? "AI is on but not set up yet, so nothing is sent."
          : local
            ? `${cap(sent.what)} ${sent.plural ? "go" : "goes"} to ${name}, running on this computer. Nothing leaves it.`
            : `${cap(sent.what)} ${sent.plural ? "are" : "is"} sent to ${name} for the AI features you turned on.`,
      leaves: ready && !local,
      policy: ready && !local && p.preset === "openai" ? OPENAI_POLICY : undefined,
      tab: "ai",
      to: ready && !local ? name : undefined,
    },
  ];
  if (s.deepgramApiKey?.trim() || p.apiKey?.trim()) {
    flows.push({
      id: "keys",
      title: "Your API keys",
      detail: opts.mac
        ? "Stored in Voki's settings on this computer, and sent only to the service each one is for."
        : "Stored in Windows Credential Manager, and sent only to the service each one is for.",
      leaves: false,
    });
  }
  flows.push(
    {
      id: "models",
      title: "Speech models",
      detail:
        "Downloaded from Hugging Face when you choose one, then checked so a damaged or altered file is never used. Hugging Face sees an ordinary download, with your IP address, like any website.",
      leaves: false,
      downloadsOnly: true,
    },
    {
      id: "updates",
      title: "Update checks",
      detail:
        opts.autoCheck === false
          ? "Only when you click Check for updates. Updates are signed by Voki and checked before they install."
          : "Voki asks GitHub for the latest version every few hours, an ordinary request with your IP address. Updates are signed by Voki and checked before they install.",
      leaves: false,
      downloadsOnly: true,
    },
  );
  return flows;
}

/** The one-line answer: what leaves, if anything. */
export function privacyVerdict(flows: DataFlow[]): { leaves: boolean; text: string } {
  const out = flows.filter((f) => f.leaves);
  if (!out.length) return { leaves: false, text: "Nothing you say or write leaves this computer." };
  const what = out.map((f) => `${f.id === "speech" ? "your voice" : "your text"}${f.to ? ` (to ${f.to})` : ""}`);
  return { leaves: true, text: `Leaves this computer: ${what.join(" and ")}.` };
}
