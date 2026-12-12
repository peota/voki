import { describe, expect, it } from "vitest";
import { finishCode, spokenCode } from "./devmode";
import { appName, developerOn, isTerminal, migrateDeveloperMode, ruleFor, settingsForApp } from "./profiles";
import { defaultSettings } from "../stores/appStore";

describe("spoken code", () => {
  it("spoken_symbols", () => {
    expect(spokenCode("console dot log open paren hello close paren")).toBe("console.log(hello)");
    expect(spokenCode("file underscore name dot txt")).toBe("file_name.txt");
    expect(spokenCode("x equals y plus one")).toBe("x = y + one");
    expect(spokenCode("if a not equals b open brace")).toBe("if a != b {");
    expect(spokenCode("items comma count")).toBe("items, count");
    expect(spokenCode("say quote hello world quote now")).toBe('say "hello world" now');
    expect(spokenCode("cd tilde slash projects")).toBe("cd ~/projects");
    expect(spokenCode("ls dash la")).toBe("ls -la");
    expect(spokenCode("main hyphen nav")).toBe("main-nav");
    expect(spokenCode("Open paren, x close paren.")).toBe("(x)");
  });

  it("case_commands", () => {
    expect(spokenCode("camel case get user name")).toBe("getUserName");
    expect(spokenCode("Camel case, get user name.")).toBe("getUserName.");
    expect(spokenCode("const snake case max retry count equals five")).toBe("const max_retry_count = five");
    expect(spokenCode("camel case user name dot length")).toBe("userName.length");
    expect(spokenCode("snake case max retry count, equals five")).toBe("max_retry_count, = five");
    expect(spokenCode("kebab case main nav bar")).toBe("main-nav-bar");
    expect(spokenCode("pascal case user service")).toBe("UserService");
    expect(spokenCode("constant case max size")).toBe("MAX_SIZE");
    expect(spokenCode("all caps todo")).toBe("TODO");
  });

  it("line_breaks_stay", () => {
    expect(spokenCode("first line new line second dot")).toBe("first line\nsecond.");
  });

  it("finishing_a_phrase", () => {
    expect(finishCode("Git status.", { terminal: false })).toBe("git status");
    expect(finishCode("Run the tests. Then commit.", { terminal: false })).toBe("run the tests. Then commit.");
    expect(finishCode("I think so.", { terminal: false })).toBe("I think so");
    expect(finishCode("Voki is great.", { terminal: false, vocabulary: ["Voki"] })).toBe("Voki is great");
    expect(finishCode("README first.", { terminal: false })).toBe("README first");
    expect(finishCode("getUserName.", { terminal: false })).toBe("getUserName");
    expect(finishCode("Wait...", { terminal: false })).toBe("wait...");
  });

  it("terminal_gets_one_line", () => {
    expect(finishCode("git add .\ngit commit\n", { terminal: true })).toBe("git add . git commit");
  });
});

describe("app rules", () => {
  const rules = [{ app: "code.exe", name: "VS Code", developer: true, aiMode: "light" as const }];
  const s = { ...defaultSettings, appRules: rules, aiMode: "rewrite" as const };

  it("rule_overrides_globals", () => {
    const out = settingsForApp(s, { id: "Code.exe", name: "Code" });
    expect(developerOn(out)).toBe(true);
    expect(out.aiMode).toBe("light");
    expect(out.writingStyle).toBe(s.writingStyle);
  });

  it("unknown_app_uses_globals", () => {
    expect(settingsForApp(s, { id: "winword.exe", name: "WINWORD" })).toBe(s);
    expect(settingsForApp(s, null)).toBe(s);
  });

  it("editors_group_turns_dev_mode_on_in_code_apps_only", () => {
    const g = { ...defaultSettings, developerMode: "editors" as const };
    expect(developerOn(settingsForApp(g, { id: "cursor.exe", name: "Cursor" }))).toBe(true);
    expect(developerOn(settingsForApp(g, { id: "python.exe", name: "python", terminal: true }))).toBe(true);
    expect(developerOn(settingsForApp(g, { id: "winword.exe", name: "Word" }))).toBe(false);
    expect(developerOn(settingsForApp(g, null))).toBe(false);
    // A rule can turn it off in one editor
    const off = { ...g, appRules: [{ app: "cursor.exe", name: "Cursor", developer: false }] };
    expect(developerOn(settingsForApp(off, { id: "cursor.exe", name: "Cursor" }))).toBe(false);
  });

  it("rules_without_dev_override_keep_globals", () => {
    expect(ruleFor(rules, undefined)).toBeUndefined();
  });

  it("known_apps", () => {
    expect(appName({ id: "code.exe", name: "Code" })).toBe("VS Code");
    expect(appName({ id: "slack.exe", name: "slack" })).toBe("Slack");
    expect(isTerminal("WindowsTerminal.exe")).toBe(true);
    expect(isTerminal("com.apple.Terminal")).toBe(true);
    expect(isTerminal("code.exe")).toBe(false);
    expect(migrateDeveloperMode(true)).toBe("everywhere");
    expect(migrateDeveloperMode(false)).toBe("off");
    expect(migrateDeveloperMode("editors")).toBe("editors");
  });
});

describe("typed apps", () => {
  it("typed_names_resolve_to_program_ids", async () => {
    const { resolveTypedApp } = await import("./profiles");
    const recent = [{ id: "olk.exe", name: "Outlook" }];
    expect(resolveTypedApp("outlook", recent, false)).toEqual({ id: "olk.exe", name: "Outlook" });
    expect(resolveTypedApp("VS Code", [], false)).toEqual({ id: "code.exe", name: "VS Code" });
    expect(resolveTypedApp("Slack", [], false)).toEqual({ id: "slack.exe", name: "Slack" });
    expect(resolveTypedApp("slack.exe", [], false)).toEqual({ id: "slack.exe", name: "Slack" });
    expect(resolveTypedApp("VS Code", [], true)).toEqual({ id: "com.microsoft.vscode", name: "VS Code" });
    expect(resolveTypedApp("  ", [], false)).toBeNull();
  });
});
