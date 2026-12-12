import { describe, expect, it, vi } from "vitest";
import { postProcess } from "./pipeline";
import { defaultSettings, type AppSettings } from "../stores/appStore";
import type { ChatFn } from "./enhance";

const READY = { preset: "openai" as const, baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", apiKey: "sk-test" };
const settings = (over: Partial<AppSettings>): AppSettings => ({ ...defaultSettings, aiProvider: READY, ...over });
/** A fake provider: answers with `reply(transcript)`. */
const fakeChat = (reply: (text: string) => string) =>
  vi.fn<ChatFn>(async (_p, messages) => reply(messages[1].content.replace(/^<transcript>\n|\n<\/transcript>$/g, "")));

describe("postProcess", () => {
  it("literal_without_translation_makes_no_request", async () => {
    const chat = fakeChat((t) => t);
    const out = await postProcess("um hello", settings({ aiMode: "literal", translationEnabled: false }), { chat });
    expect(chat).not.toHaveBeenCalled();
    expect(out).toEqual({ text: "um hello", original: "um hello", translated: false, enhanced: null, aiError: null, aiSkipped: null, translatedTo: null });
  });

  it("replacements_run_before_the_ai", async () => {
    const chat = fakeChat((t) => `[fr] ${t}`);
    const out = await postProcess(
      "btw hello",
      settings({ replacements: [{ from: "btw", to: "by the way" }], translationEnabled: true, targetLanguage: "fr" }),
      { chat },
    );
    expect(chat.mock.calls[0][1][1].content).toContain("by the way hello");
    expect(out).toMatchObject({ text: "[fr] by the way hello", original: "by the way hello", translated: true, enhanced: null, translatedTo: "fr" });
  });

  it("light_and_translation_in_one_request", async () => {
    const chat = fakeChat(() => "Bonjour.");
    const onAi = vi.fn();
    const out = await postProcess("um hello", settings({ aiMode: "light", translationEnabled: true, targetLanguage: "fr" }), { chat, onAi });
    expect(chat).toHaveBeenCalledTimes(1);
    const system = chat.mock.calls[0][1][0].content;
    expect(system).toContain("Remove filler words");
    expect(system).toContain("translate the result into French");
    expect(out).toMatchObject({ text: "Bonjour.", translated: true, enhanced: "light", aiError: null });
    expect(onAi.mock.calls).toEqual([["translating"], [null]]);
  });

  it("ai_failure_delivers_original", async () => {
    const chat = vi.fn<ChatFn>(async () => {
      throw "No answer from api.openai.com in 12 s";
    });
    const onAi = vi.fn();
    const out = await postProcess("btw", settings({ aiMode: "light", replacements: [{ from: "btw", to: "by the way" }] }), { chat, onAi });
    expect(out).toMatchObject({ text: "by the way", original: "by the way", translated: false, enhanced: null, aiError: "No answer from api.openai.com in 12 s" });
    expect(onAi.mock.calls).toEqual([["polishing"], [null]]);
  });

  it("script_change_is_rejected", async () => {
    // A cleanup that came back translated: the Hebrew original is delivered
    const chat = fakeChat(() => "Hi, I wanted to say that the meeting is moved to tomorrow.");
    const out = await postProcess("אממ היי רציתי להגיד שהפגישה זזה למחר", settings({ aiMode: "light" }), { chat, language: "he" });
    expect(out.text).toBe("אממ היי רציתי להגיד שהפגישה זזה למחר");
    expect(out.aiError).toBe("The AI changed the language");
    expect(out.enhanced).toBeNull();
  });

  it("unconfigured_provider_skips_ai", async () => {
    const chat = fakeChat((t) => t);
    const out = await postProcess("hello", settings({ aiMode: "light", aiProvider: { ...READY, apiKey: "" } }), { chat });
    expect(chat).not.toHaveBeenCalled();
    expect(out).toMatchObject({ text: "hello", aiError: null, aiSkipped: "Add your API key." });
  });

  it("text_removed_by_rules_is_empty", async () => {
    const chat = fakeChat((t) => t);
    const out = await postProcess("um", settings({ aiMode: "light", replacements: [{ from: "um", to: "" }] }), { chat });
    expect(out).toMatchObject({ text: "", original: "" });
    expect(chat).not.toHaveBeenCalled();
  });

  it("cleanup_result_is_delivered_with_mode", async () => {
    const chat = fakeChat(() => "<think>fillers out</think>\nSo, I think we should ship it.");
    const out = await postProcess("so um I think uh we should ship it", settings({ aiMode: "rewrite", writingStyle: "formal" }), { chat });
    expect(chat.mock.calls[0][2]).toBe(0.3);
    expect(chat.mock.calls[0][1][0].content).toContain("Writing style: Use a formal");
    expect(out).toMatchObject({ text: "So, I think we should ship it.", original: "so um I think uh we should ship it", enhanced: "rewrite", aiError: null });
  });
});

describe("developer mode in the pipeline", () => {
  it("prose_untouched_without_dev_mode", async () => {
    const out = await postProcess("open the file dot txt and see.", settings({ aiMode: "literal" }));
    expect(out.text).toBe("open the file dot txt and see.");
  });

  it("dev_mode_codes_and_finishes", async () => {
    const out = await postProcess("Git commit dash m quote fix quote.", settings({ aiMode: "literal", developerMode: "everywhere" }));
    expect(out.text).toBe('git commit -m "fix"');
  });

  it("terminal_gets_one_line_even_after_ai", async () => {
    const chat = fakeChat(() => "git add .\ngit push");
    const out = await postProcess("git add dot new line git push", settings({ aiMode: "light", developerMode: "everywhere" }), {
      chat,
      terminal: true,
    });
    expect(chat.mock.calls[0][1][0].content).toContain("code editor or terminal");
    expect(out.text).toBe("git add . git push");
  });
});

describe("transform", () => {
  it("transform_request_and_reply", async () => {
    const { transformText } = await import("./enhance");
    const chat = vi.fn<ChatFn>(async () => "<text>\nHi team, the meeting moved to Monday.\n</text>");
    const out = await transformText("hey guys meeting is monday now", "make it more formal", settings({}), { chat });
    expect(out).toEqual({ text: "Hi team, the meeting moved to Monday." });
    const user = chat.mock.calls[0][1][1].content;
    expect(user).toContain("<instruction>\nmake it more formal\n</instruction>");
    expect(user).toContain("<text>\nhey guys meeting is monday now\n</text>");
  });

  it("transform_needs_a_provider", async () => {
    const { transformText } = await import("./enhance");
    const out = await transformText("x", "shorter", settings({ aiProvider: { ...READY, apiKey: "" } }));
    expect(out).toEqual({ error: "Set up AI in Settings → AI to change selected text" });
  });
});
