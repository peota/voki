/** How often a running Voki looks for an update (it also checks at launch). */
export const UPDATE_CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/** Saved just before installing, shown once after the restart. */
export interface JustUpdated {
  version: string;
  /** The version it was updated from. */
  from?: string;
  notes: string | null;
}

/** The last finished update check (manual or background). */
export interface LastCheck {
  at: number;
  /** The server answered. */
  ok: boolean;
}

/** "today at 10:14", "yesterday at 09:02", "3 days ago". */
export function whenChecked(at: number, now = Date.now()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day = (t: number) => new Date(new Date(t).toDateString()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  return `${days} days ago`;
}

/** Release notes as blocks: GitHub markdown reduced to headings, list items and paragraphs. */
export type NoteBlock = { kind: "heading" | "item" | "text"; parts: NotePart[] };
/** Inline pieces: plain text, **bold**, or a [link](https://…). */
export type NotePart = { text: string; bold?: boolean; href?: string };

export function parseNotes(md: string): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  for (const raw of md.replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const item = /^[-*+]\s+(.*)$/.exec(line);
    if (heading) blocks.push({ kind: "heading", parts: inline(heading[1]) });
    else if (item) blocks.push({ kind: "item", parts: inline(item[1]) });
    else blocks.push({ kind: "text", parts: inline(line) });
  }
  return blocks;
}

function inline(text: string): NotePart[] {
  const parts: NotePart[] = [];
  const re = /\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|`([^`]+)`/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index) });
    if (m[1]) parts.push({ text: m[1], bold: true });
    else if (m[2]) parts.push({ text: m[2], href: m[3] });
    else parts.push({ text: m[4] });
    last = re.lastIndex;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/** An updater error in plain words. `step` is what was being done. */
export function updateErrorMessage(raw: string, step: "check" | "download" | "install"): string {
  const e = raw.toLowerCase();
  if (/signature|minisign|verif/.test(e)) return "The download didn't verify, so nothing was installed. Try again later.";
  if (/space|os error 112|enospc|disk full/.test(e)) return "Not enough disk space to download the update. Free some space and try again.";
  if (/permission|access is denied|os error 5\b/.test(e)) return "Windows didn't allow the installer to run. Try again, or download it from the releases page.";
  if (/network|request|connect|dns|timed out|timeout|offline|fetch|tls|certificate|valid release json|status code/.test(e)) {
    return step === "check"
      ? "Couldn't reach the update server. Check your internet connection."
      : "The download stopped. Check your internet connection and try again.";
  }
  if (step === "check") return "Couldn't check for updates. Try again later.";
  if (step === "download") return "The update didn't download. Try again later.";
  return "The update didn't install. Try again, or download it from the releases page.";
}
