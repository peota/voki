import { describe, expect, it } from "vitest";
import { connectionKey, deepgramKeyterms, MAX_KEYTERMS, normalizeVocabulary } from "./vocabulary";

describe("vocabulary", () => {
  it("normalizes_and_dedupes", () => {
    expect(normalizeVocabulary(["  Voki ", "", "voki", "Tauri  app", "   ", "תל אביב", "VOKI"])).toEqual([
      "Voki",
      "Tauri app",
      "תל אביב",
    ]);
  });

  it("keyterms_are_capped", () => {
    const terms = Array.from({ length: 150 }, (_, i) => `term${i}`);
    const keyterms = deepgramKeyterms(terms);
    expect(keyterms).toHaveLength(MAX_KEYTERMS);
    expect(keyterms[0]).toBe("term0");
    expect(deepgramKeyterms(["a", "A", " "])).toEqual(["a"]);
  });

  it("vocabulary_change_forces_reconnect", () => {
    const base = { apiKey: "k", language: "en", encoding: "webm-opus" as const, keyterms: ["Voki"] };
    expect(connectionKey(base)).toBe(connectionKey({ ...base, keyterms: ["Voki"] }));
    expect(connectionKey(base)).not.toBe(connectionKey({ ...base, keyterms: ["Voki", "Tauri"] }));
    expect(connectionKey(base)).not.toBe(connectionKey({ ...base, keyterms: [] }));
    expect(connectionKey(base)).not.toBe(connectionKey({ ...base, language: "he" }));
  });
});
