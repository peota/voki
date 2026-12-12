import { describe, expect, it } from "vitest";
import { applyReplacements } from "./replacements";
import { postProcess } from "./pipeline";
import { defaultSettings } from "../stores/appStore";

/** Same samples as MIXED_DIRECTION_SAMPLES in history.rs. */
const SAMPLES = [
  "שלום, I'm using Voki 2.0 (beta) היום.",
  "Meeting at 10:30 עם דנה (בחדר 3) - 50% done!",
  'המחיר הוא $1,234.50 (כולל מע"מ) => ok 👍',
  "ראה https://example.com/page?q=1&x=2 ואז [סוגריים] {ועוד}",
  "שורה ראשונה\nSecond line 123\n- נקודה 1.",
  "Start in English, ממשיכים בעברית, and back: 3.14 / -7 / 1e5 #tag @name",
];

const BIDI_CONTROLS = /[‎‏‪-‮⁦-⁩]/;

describe("mixed-direction text", () => {
  it("mixed_direction_text_is_unchanged", async () => {
    const rules = [{ from: "קפה", to: "coffee" }]; // matches none of the samples
    for (const text of SAMPLES) {
      expect(applyReplacements(text, rules)).toBe(text);
      const out = await postProcess(text, { ...defaultSettings, replacements: rules });
      expect(out.text).toBe(text);
      expect(BIDI_CONTROLS.test(out.text)).toBe(false);
    }
  });

  it("replacements_inside_mixed_text_keep_everything_else", () => {
    const rules = [
      { from: "Voki", to: "ווקי" },
      { from: "דנה", to: "Dana" },
    ];
    expect(applyReplacements(SAMPLES[0], rules)).toBe("שלום, I'm using ווקי 2.0 (beta) היום.");
    expect(applyReplacements(SAMPLES[1], rules)).toBe("Meeting at 10:30 עם Dana (בחדר 3) - 50% done!");
    // A Hebrew word next to punctuation and parentheses is still a whole word
    expect(applyReplacements("(דנה), דנה.", rules)).toBe("(Dana), Dana.");
  });
});
