import { describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { defaultSettings } from "../stores/appStore";
import { secretsOf, withSecrets, withoutSecrets } from "./secrets";

const withKeys = {
  ...defaultSettings,
  deepgramApiKey: "dg-key",
  aiProvider: { ...defaultSettings.aiProvider, apiKey: "sk-key" },
};

describe("API keys outside settings.json", () => {
  it("strips both keys and nothing else", () => {
    const clean = withoutSecrets(withKeys);
    expect(secretsOf(clean)).toEqual({ deepgram: "", ai: "" });
    expect(clean.aiProvider.baseUrl).toBe(withKeys.aiProvider.baseUrl);
    expect(withKeys.deepgramApiKey).toBe("dg-key");
  });

  it("fills keys from the store, keeping the file's value when the store has none", () => {
    const clean = withoutSecrets(withKeys);
    expect(secretsOf(withSecrets(clean, { deepgram: "dg-key", ai: "sk-key" }))).toEqual({ deepgram: "dg-key", ai: "sk-key" });
    expect(secretsOf(withSecrets(withKeys, { deepgram: "", ai: "" }))).toEqual({ deepgram: "dg-key", ai: "sk-key" });
  });
});
