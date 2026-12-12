import type { AppRule, AppSettings, DeveloperMode } from "../stores/appStore";

/** The app being typed into, as Rust reports it at hotkey press (`apps.rs`). */
export interface ForegroundApp {
  /** Windows: the executable name in lowercase ("code.exe"); macOS: the bundle id. */
  id: string;
  name: string;
  /** A terminal or console window (Rust knows from the window's class). */
  terminal?: boolean;
}

type AppKind = "editor" | "terminal";

/** Apps Voki knows by name: code editors and terminals, on Windows and macOS. */
export const KNOWN_APPS: Record<string, { name: string; kind: AppKind }> = {
  "code.exe": { name: "VS Code", kind: "editor" },
  "code - insiders.exe": { name: "VS Code Insiders", kind: "editor" },
  "cursor.exe": { name: "Cursor", kind: "editor" },
  "windsurf.exe": { name: "Windsurf", kind: "editor" },
  "devenv.exe": { name: "Visual Studio", kind: "editor" },
  "idea64.exe": { name: "IntelliJ IDEA", kind: "editor" },
  "pycharm64.exe": { name: "PyCharm", kind: "editor" },
  "webstorm64.exe": { name: "WebStorm", kind: "editor" },
  "rider64.exe": { name: "Rider", kind: "editor" },
  "zed.exe": { name: "Zed", kind: "editor" },
  "sublime_text.exe": { name: "Sublime Text", kind: "editor" },
  "notepad++.exe": { name: "Notepad++", kind: "editor" },
  "windowsterminal.exe": { name: "Windows Terminal", kind: "terminal" },
  "cmd.exe": { name: "Command Prompt", kind: "terminal" },
  "powershell.exe": { name: "PowerShell", kind: "terminal" },
  "pwsh.exe": { name: "PowerShell 7", kind: "terminal" },
  "wezterm-gui.exe": { name: "WezTerm", kind: "terminal" },
  "alacritty.exe": { name: "Alacritty", kind: "terminal" },
  "warp.exe": { name: "Warp", kind: "terminal" },
  "mintty.exe": { name: "Git Bash", kind: "terminal" },
  "conhost.exe": { name: "Console", kind: "terminal" },
  "openconsole.exe": { name: "Console", kind: "terminal" },
  "hyper.exe": { name: "Hyper", kind: "terminal" },
  "tabby.exe": { name: "Tabby", kind: "terminal" },
  "putty.exe": { name: "PuTTY", kind: "terminal" },
  "kitty.exe": { name: "KiTTY", kind: "terminal" },
  "com.microsoft.vscode": { name: "VS Code", kind: "editor" },
  "com.todesktop.230313mzl4w4u92": { name: "Cursor", kind: "editor" },
  "com.exafunction.windsurf": { name: "Windsurf", kind: "editor" },
  "com.jetbrains.intellij": { name: "IntelliJ IDEA", kind: "editor" },
  "com.jetbrains.pycharm": { name: "PyCharm", kind: "editor" },
  "com.jetbrains.webstorm": { name: "WebStorm", kind: "editor" },
  "dev.zed.zed": { name: "Zed", kind: "editor" },
  "com.sublimetext.4": { name: "Sublime Text", kind: "editor" },
  "com.apple.dt.xcode": { name: "Xcode", kind: "editor" },
  "com.apple.terminal": { name: "Terminal", kind: "terminal" },
  "com.googlecode.iterm2": { name: "iTerm2", kind: "terminal" },
  "dev.warp.warp-stable": { name: "Warp", kind: "terminal" },
  "com.mitchellh.ghostty": { name: "Ghostty", kind: "terminal" },
};

const key = (id: string) => id.trim().toLowerCase();

/** A friendly name for an app id ("code.exe" → "VS Code"). */
export function appName(app: ForegroundApp): string {
  const known = KNOWN_APPS[key(app.id)]?.name;
  if (known) return known;
  const name = app.name || app.id;
  // "slack" (from slack.exe) → "Slack"
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Terminals run a pasted line break as a command. */
export function isTerminal(id: string | undefined | null): boolean {
  return !!id && KNOWN_APPS[key(id)]?.kind === "terminal";
}

/** This app is a terminal: Rust saw a terminal window, or Voki knows the program. */
export function appIsTerminal(app: ForegroundApp | null | undefined): boolean {
  return !!app && (app.terminal === true || isTerminal(app.id));
}

/** The rule for this app, if there is one. */
export function ruleFor(rules: AppRule[] | undefined, appId: string | undefined | null): AppRule | undefined {
  if (!appId) return undefined;
  return (rules ?? []).find((r) => key(r.app) === key(appId));
}

/** A code editor or terminal Voki knows, or a window Rust saw as a terminal. */
export function isCodeApp(app: ForegroundApp | null | undefined): boolean {
  return !!app && (appIsTerminal(app) || KNOWN_APPS[key(app.id)]?.kind === "editor");
}

/** Whether Developer mode is on for a dictation, once `settingsForApp` has applied. */
export function developerOn(s: Pick<AppSettings, "developerMode">): boolean {
  // Settings from before the three-way choice stored true
  return s.developerMode === "everywhere" || (s.developerMode as unknown) === true;
}

/** Settings saved when Developer mode was a switch. */
export function migrateDeveloperMode(value: unknown): DeveloperMode {
  if (value === true) return "everywhere";
  return value === "editors" || value === "everywhere" ? value : "off";
}

/**
 * The settings for a dictation into `app`: its rule's overrides on top of the
 * global settings. `developerMode` comes out as "everywhere" (on for this
 * dictation) or "off".
 */
export function settingsForApp(s: AppSettings, app: ForegroundApp | null | undefined): AppSettings {
  const rule = ruleFor(s.appRules, app?.id);
  const global = migrateDeveloperMode(s.developerMode);
  const devOn = rule?.developer ?? (global === "everywhere" || (global === "editors" && isCodeApp(app)));
  const developerMode: DeveloperMode = devOn ? "everywhere" : "off";
  if (!rule) return developerMode === s.developerMode ? s : { ...s, developerMode };
  return {
    ...s,
    aiMode: rule.aiMode ?? s.aiMode,
    writingStyle: rule.writingStyle ?? s.writingStyle,
    translationEnabled: rule.translate ?? s.translationEnabled,
    developerMode,
  };
}

/**
 * The app someone typed in Settings → Apps: a name of an app they've dictated
 * into or one Voki knows ("Slack", "VS Code"), else the program they named.
 * On Windows ".exe" is added when missing.
 */
export function resolveTypedApp(typed: string, recent: { id: string; name: string }[], isMac: boolean): { id: string; name: string } | null {
  const t = typed.trim();
  if (!t) return null;
  const k = key(t);
  const seen = recent.find((a) => key(a.name) === k || key(a.id) === k);
  if (seen) return { id: seen.id, name: seen.name };
  const known = Object.entries(KNOWN_APPS).find(([id, info]) => (key(info.name) === k || id === k) && id.endsWith(".exe") !== isMac);
  if (known) return { id: known[0], name: known[1].name };
  const id = isMac || k.includes(".") ? k : `${k}.exe`;
  const name = t.replace(/\.exe$/i, "");
  return { id, name: name.charAt(0).toUpperCase() + name.slice(1) };
}
