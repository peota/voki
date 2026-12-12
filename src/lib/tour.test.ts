import { describe, expect, it } from "vitest";
import { defaultSettings } from "../stores/appStore";
import { aiReady } from "./enhance";
import {
  addWords,
  aiServiceName,
  codePreview,
  hasWholeWord,
  lastTryText,
  localProvider,
  offerTransformKeys,
  practiceErrorNote,
  practiceLanded,
  rememberTryText,
  transformLanded,
  wordInPractice,
} from "./tour";

describe("tour", () => {
  it("addWords keeps the dictionary and skips words already in it, any case", () => {
    const r = addWords(["Voki", "Tauri"], "kubernetes, voki ,  Shachar  ");
    expect(r.next).toEqual(["Voki", "Tauri", "kubernetes", "Shachar"]);
    expect(r.added).toEqual(["kubernetes", "Shachar"]);
    expect(r.already).toEqual(["voki"]);
    // Nothing new: the same array, so nothing is saved
    const same = ["Voki"];
    expect(addWords(same, "VOKI").next).toBe(same);
    expect(addWords(same, " , ").added).toEqual([]);
    // Twice in one entry counts once
    expect(addWords([], "Ivrit, ivrit").added).toEqual(["Ivrit"]);
  });

  it("the words card passes only on a dictation that landed in the box and spells the word exactly, as a whole word", () => {
    const said = "Can you ask Shachar about the release?";
    expect(wordInPractice(said, said, ["Voki", "Shachar"], ["Shachar"])).toBe("Shachar");
    // Spacing aside
    expect(wordInPractice("Can you ask  Shachar about the release?", said, ["Shachar"])).toBe("Shachar");
    // Exact spelling: the engine's own capitalization isn't the dictionary's
    expect(wordInPractice("can you ask shachar", "can you ask shachar", ["Shachar"])).toBeNull();
    // Whole words only, on Unicode boundaries (a Hebrew prefix is part of the word)
    expect(wordInPractice("Vokis are great", "Vokis are great", ["Voki"])).toBeNull();
    expect(wordInPractice("Try ivrit.ai today", "Try ivrit.ai today", ["ivrit.ai"])).toBe("ivrit.ai");
    expect(hasWholeWord("שלום לשחר", "שחר")).toBe(false);
    expect(hasWholeWord("שלום שחר!", "שחר")).toBe(true);
    // Words added on the card are the ones asked for; the rest of the dictionary counts only when none were
    expect(wordInPractice("Voki works", "Voki works", ["Voki", "Shachar"], ["Shachar"])).toBeNull();
    expect(wordInPractice("Voki works", "Voki works", ["Voki", "Shachar"], [])).toBe("Voki");
    // Removed from the dictionary since: not asked for any more
    expect(wordInPractice("Voki works", "Voki works", ["Voki"], ["Shachar"])).toBe("Voki");
    // Typed by hand (no delivered dictation), or a dictation without the word
    expect(wordInPractice(said, null, ["Shachar"])).toBeNull();
    expect(wordInPractice("Let's ship it", "Let's ship it", ["Shachar"])).toBeNull();
    // Delivered but not in the box yet (copied, paste on its way)
    expect(wordInPractice("", said, ["Shachar"])).toBeNull();
    expect(practiceLanded(`Note: ${said}`, said)).toBe(true);
  });

  it("a practice dictation that couldn't start names the microphone problem like Try it", () => {
    expect(practiceErrorNote("No microphone found", false)).toMatch(/^Voki couldn't find a microphone/);
    expect(practiceErrorNote("Microphone permission denied", false)).toMatch(/^Windows is blocking microphone access/);
    expect(practiceErrorNote("Microphone permission denied", true)).toMatch(/^macOS is blocking Voki/);
    expect(practiceErrorNote("The microphone is in use by another app", false)).toMatch(/^Another app is holding the microphone/);
    expect(practiceErrorNote("Microphone format unsupported", false)).toMatch(/^Voki can't use this microphone/);
    expect(practiceErrorNote("Model not loaded", false)).toBe("Model not loaded");
  });

  it("the Developer mode card shows what the pipeline makes of the words in a code editor", () => {
    expect(codePreview("Open paren x close paren.", "editors")).toEqual({ code: "(x)", label: "In a code editor this becomes" });
    expect(codePreview("open paren x close paren", "off").label).toMatch(/^With Developer mode on/);
    // Everywhere: the box already got code, and it stays the same
    expect(codePreview("(x)", "everywhere")).toEqual({ code: "(x)", label: "Developer mode is on everywhere, so it was pasted as code" });
    expect(codePreview("Camel case get user name.", "editors").code).toBe("getUserName");
  });

  it("the Try it sentence is kept in memory for the cleanup card", () => {
    rememberTryText("  So I think   this works. ");
    expect(lastTryText()).toBe("So I think this works.");
    rememberTryText("");
    expect(lastTryText()).toBeNull();
  });

  it("offers Ctrl+Alt+Space only while nothing is set and the keys are free", () => {
    expect(offerTransformKeys(defaultSettings, false)?.hotkey).toBe("Ctrl+Alt+Space");
    // macOS: ⌘⌥Space (Finder search) and ⌃⌥Space (input source) are taken by the system
    expect(offerTransformKeys(defaultSettings, true)).toEqual({ hotkey: "Ctrl+Alt+Shift+Space", label: "⌃⌥⇧Space" });
    // A reopened tour with keys already set: no suggestion, nothing replaced
    expect(offerTransformKeys({ ...defaultSettings, transformHotkey: "Alt+T" }, false)).toBeNull();
    // Taken by another Voki hotkey
    expect(offerTransformKeys({ ...defaultSettings, hotkey: "Ctrl+Alt+Space" }, false)).toBeNull();
    expect(offerTransformKeys({ ...defaultSettings, pasteLastHotkey: "Alt+Ctrl+Space" }, false)).toBeNull();
  });

  it("the transform card passes only when the box holds the delivered text", () => {
    const sample = "hey can u send me the file by tomorrow";
    const polite = "Hi, could you please send me the file by tomorrow?";
    expect(transformLanded(polite, polite, sample)).toBe(true);
    // Spacing and surrounding text don't matter
    expect(transformLanded(`  ${polite.replace(" ", "  ")}
`, polite, sample)).toBe(true);
    expect(transformLanded(`Note: ${polite}`, polite, sample)).toBe(true);
    // Typed by hand, or delivered somewhere else
    expect(transformLanded("hey can you send the file", polite, sample)).toBe(false);
    // Nothing delivered, or the box still has the sample
    expect(transformLanded(polite, null, sample)).toBe(false);
    expect(transformLanded(sample, sample, sample)).toBe(false);
  });

  it("a detected local server becomes a ready provider with no key", () => {
    const p = localProvider({ preset: "lmstudio", models: ["qwen3-8b", "gemma"] })!;
    expect(p).toEqual({ preset: "lmstudio", baseUrl: "http://localhost:1234/v1", model: "qwen3-8b", apiKey: "" });
    expect(aiReady({ aiProvider: p })).toBe(true);
    expect(aiServiceName(p)).toBe("LM Studio");
    // Running, but no models to use yet
    expect(localProvider({ preset: "ollama", models: [] })).toBeNull();
    expect(aiServiceName({ preset: "custom", baseUrl: "https://ai.example.com/v1", model: "m", apiKey: "" })).toBe("ai.example.com");
  });
});
