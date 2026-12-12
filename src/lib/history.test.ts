import { describe, expect, it } from "vitest";
import { defaultRetryModel, hotkeysEqual, pasteLastConflict } from "./history";
import type { WhisperModelInfo } from "./stt";

const model = (id: string, downloaded: boolean): WhisperModelInfo => ({
  id,
  name: id,
  size_label: "",
  note: null,
  downloaded,
});

describe("history helpers", () => {
  it("default_retry_model_is_next_larger_downloaded", () => {
    const models = [model("base", true), model("small", false), model("medium", true), model("ivrit-turbo", true)];
    // small isn't downloaded: skip to medium
    expect(defaultRetryModel(models, "base", "en")).toBe("medium");
    // Nothing larger for English (Hebrew Turbo is tuned for Hebrew): the same model again
    expect(defaultRetryModel(models, "medium", "en")).toBe("medium");
    // For Hebrew, Hebrew Turbo is the next step up
    expect(defaultRetryModel(models, "medium", "he")).toBe("ivrit-turbo");
    // Unknown model (cloud): the first downloaded one
    expect(defaultRetryModel(models, "nova-3", "en")).toBe("base");
    expect(defaultRetryModel([model("base", false)], "base", "en")).toBeNull();
  });

  it("hotkeys_compare_by_keys", () => {
    expect(hotkeysEqual("Ctrl+Shift+Space", "shift+ctrl+space")).toBe(true);
    expect(hotkeysEqual("Ctrl+Shift+Space", "Ctrl+Space")).toBe(false);
    expect(hotkeysEqual("Control+V", "Ctrl+V")).toBe(true);
  });

  it("paste_last_conflicts", () => {
    expect(pasteLastConflict("", "Ctrl+Shift+Space")).toBeNull();
    expect(pasteLastConflict("Ctrl+Alt+V", "Ctrl+Shift+Space")).toBeNull();
    expect(pasteLastConflict("Ctrl+Shift+Space", "Ctrl+Shift+Space")).toMatch(/dictation/);
    expect(pasteLastConflict("Shift+Alt+V", "Ctrl+Shift+Space")).toMatch(/auto-paste/);
    // Paste-original can't take paste-last's keys, and the other way round
    expect(pasteLastConflict("Alt+Ctrl+V", "Ctrl+Shift+Space", "Ctrl+Alt+V")).toMatch(/already used/);
    expect(pasteLastConflict("Ctrl+Alt+O", "Ctrl+Shift+Space", "Ctrl+Alt+V")).toBeNull();
  });
});
