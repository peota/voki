import { describe, expect, it } from "vitest";
import { deepgramPlan, firstRunLanguages, languageSuggestions, migrateLanguageSettings, modelsForLanguages, normalizeLanguages, starterModel } from "./languages";

describe("languages", () => {
  it("legacy_language_migrates", () => {
    expect(migrateLanguageSettings({ language: "he" })).toEqual({ languages: ["he"], languageMode: "fixed", language: "he" });
    expect(migrateLanguageSettings({})).toEqual({ languages: ["en"], languageMode: "fixed", language: "en" });
    // Already migrated: kept, and `language` follows the main language
    expect(migrateLanguageSettings({ language: "en", languages: ["he", "en"], languageMode: "detect" })).toEqual({
      languages: ["he", "en"],
      languageMode: "detect",
      language: "he",
    });
    expect(migrateLanguageSettings({ languages: ["en"], languageMode: "bogus" }).languageMode).toBe("fixed");
  });

  it("languages_are_normalized", () => {
    expect(normalizeLanguages([" HE", "en", "he", "", 3])).toEqual(["he", "en"]);
    expect(normalizeLanguages([])).toEqual(["en"]);
    expect(normalizeLanguages(undefined, "fr")).toEqual(["fr"]);
  });

  it("deepgram_plan_for_settings", () => {
    // Every language in multi: code-switching with hints
    expect(deepgramPlan(["he", "en"], "detect")).toEqual({ language: "multi", hints: ["he", "en"] });
    // One language outside multi: the main language, and a note saying so
    const partial = deepgramPlan(["en", "sw"], "detect");
    expect(partial.language).toBe("en");
    expect(partial.hints).toEqual([]);
    expect(partial.note).toMatch(/Swahili/);
    // Detect with one language is just that language
    expect(deepgramPlan(["he"], "detect")).toEqual({ language: "he", hints: [] });
    // Fixed / keyboard: the resolved language when it is one of mine
    expect(deepgramPlan(["he", "en"], "keyboard", "en")).toEqual({ language: "en", hints: [] });
    expect(deepgramPlan(["he", "en"], "keyboard", "ru")).toEqual({ language: "he", hints: [] });
    expect(deepgramPlan(["he", "en"], "fixed")).toEqual({ language: "he", hints: [] });
    // A language Deepgram lacks altogether
    const unsupported = deepgramPlan(["en", "haw"], "keyboard", "haw");
    expect(unsupported.language).toBe("en");
    expect(unsupported.note).toMatch(/doesn't support/);
  });
});

describe("finding a typed language", () => {
  const codes = ["en", "he", "ar", "es", "et", "fr"];
  it("language_names_in_any_form", async () => {
    const { findLanguage, languageList } = await import("./languages");
    expect(findLanguage("Hebrew", codes)).toBe("he");
    expect(findLanguage("עברית", codes)).toBe("he");
    expect(findLanguage("heb", codes)).toBe("he");
    expect(findLanguage("he", codes)).toBe("he");
    expect(findLanguage("Español", codes)).toBe("es");
    expect(findLanguage("e", codes)).toBeNull(); // English, Estonian, español…
    expect(findLanguage("Klingon", codes)).toBeNull();
    expect(languageList(["he", "en"])).toBe("Hebrew or English");
    expect(languageList(["he", "en", "ar"])).toBe("Hebrew, English or Arabic");
  });
});

describe("languages on this computer", () => {
  it("starts a new install with an accurate model for the main language", () => {
    expect(starterModel(["en", "he"]).model.id).toBe("large-v3-turbo");
    expect(starterModel(["en"]).smaller).toBeNull();
    expect(starterModel(["he", "en"]).model.id).toBe("ivrit-turbo");
    expect(starterModel(["he"]).smaller?.id).toBe("large-v3-turbo");
  });

  it("lists Hebrew Turbo only for Hebrew speakers, or when it's downloaded or in use", () => {
    const models = [
      { id: "small", downloaded: false },
      { id: "ivrit-turbo", downloaded: false },
    ];
    const ids = (l: string[], inUse: string[] = []) => modelsForLanguages(models, l, inUse).map((m) => m.id);
    expect(ids(["en", "fr"])).toEqual(["small"]);
    expect(ids(["en", "he"])).toEqual(["small", "ivrit-turbo"]);
    expect(ids(["en"], ["ivrit-turbo"])).toEqual(["small", "ivrit-turbo"]);
    expect(modelsForLanguages([{ id: "ivrit-turbo", downloaded: true }], ["en"])).toHaveLength(1);
  });

  it("suggests only languages I don't have and haven't hidden", () => {
    expect(languageSuggestions(["en", "he", "ar"], ["he"], ["ar"])).toEqual(["en"]);
    expect(languageSuggestions(["en", "en"], [])).toEqual(["en"]);
    expect(languageSuggestions([], ["en"])).toEqual([]);
  });

  it("starts a new install with up to three, in the computer's order", () => {
    expect(firstRunLanguages(["en", "he"])).toEqual(["en", "he"]);
    expect(firstRunLanguages(["de", "fr", "it", "es"])).toEqual(["de", "fr", "it"]);
    expect(firstRunLanguages([])).toBeNull();
  });
});
