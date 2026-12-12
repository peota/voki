import { describe, expect, it } from "vitest";
import { defaultSettings, type AppSettings } from "../stores/appStore";
import { dataFlows, privacyVerdict, usesAi } from "./privacy";

const s = (over: Partial<AppSettings>) => ({ ...defaultSettings, ...over });
const flow = (over: Partial<AppSettings>, id: string) => dataFlows(s(over)).find((f) => f.id === id)!;
const openai = { ...defaultSettings.aiProvider, apiKey: "sk-test" };
const ollama = { preset: "ollama" as const, baseUrl: "http://localhost:11434/v1", model: "gemma3", apiKey: "" };

describe("what leaves the computer", () => {
  it("local speech stays, cloud speech leaves (with the policy)", () => {
    expect(flow({ sttEngine: "local" }, "speech").leaves).toBe(false);
    const cloud = flow({ sttEngine: "cloud", vocabulary: ["Voki"] }, "speech");
    expect(cloud.leaves).toBe(true);
    expect(cloud.detail).toContain("dictionary words");
    expect(cloud.policy?.url).toContain("deepgram.com");
  });

  it("text leaves only for a remote AI service that is set up", () => {
    expect(flow({ aiMode: "literal", translationEnabled: false, transformHotkey: "" }, "ai").leaves).toBe(false);
    const sent = flow({ aiMode: "light", aiProvider: openai }, "ai");
    expect(sent.leaves).toBe(true);
    expect(sent.detail).toContain("OpenAI");
    expect(flow({ aiMode: "light", aiProvider: ollama }, "ai").leaves).toBe(false);
  });

  it("AI on without a key sends nothing", () => {
    const f = flow({ aiMode: "light", aiProvider: { ...openai, apiKey: "" } }, "ai");
    expect(f.leaves).toBe(false);
    expect(f.detail).toMatch(/not set up/);
  });

  it("names selected text and dictionary words", () => {
    const f = flow({ aiMode: "light", aiProvider: openai, transformHotkey: "Ctrl+Alt+T", vocabulary: ["Voki"] }, "ai");
    expect(f.detail).toBe("Your dictated text, text you select to change by voice and your dictionary words are sent to OpenAI for the AI features you turned on.");
  });

  it("the transform hotkey counts as using AI", () => {
    expect(usesAi({ aiMode: "literal", translationEnabled: false, transformHotkey: "Ctrl+Alt+T" })).toBe(true);
  });

  it("gives a one-line verdict", () => {
    expect(privacyVerdict(dataFlows(s({ sttEngine: "local", aiMode: "literal" }))).text).toBe("Nothing you say or write leaves this computer.");
    expect(privacyVerdict(dataFlows(s({ sttEngine: "cloud", aiMode: "light", aiProvider: openai }))).text).toBe(
      "Leaves this computer: your voice (to Deepgram) and your text (to OpenAI).",
    );
  });

  it("mentions where keys are kept only when there are keys", () => {
    expect(dataFlows(s({ deepgramApiKey: "" })).some((f) => f.id === "keys")).toBe(false);
    expect(dataFlows(s({ deepgramApiKey: "dg" })).find((f) => f.id === "keys")?.detail).toContain("Credential Manager");
    expect(dataFlows(s({ deepgramApiKey: "dg" }), { mac: true }).find((f) => f.id === "keys")?.detail).toContain("Voki's settings");
  });
});
