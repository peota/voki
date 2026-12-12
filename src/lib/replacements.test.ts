import { describe, expect, it } from "vitest";
import { applyReplacements } from "./replacements";

describe("applyReplacements", () => {
  it("replaces_whole_words_case_insensitively", () => {
    expect(applyReplacements("BTW it works, btw.", [{ from: "btw", to: "by the way" }])).toBe(
      "by the way it works, by the way.",
    );
  });

  it("does_not_touch_parts_of_words", () => {
    expect(applyReplacements("cat category concat cat_x", [{ from: "cat", to: "dog" }])).toBe(
      "dog category concat cat_x",
    );
  });

  it("replacements_do_not_cascade", () => {
    const rules = [
      { from: "btw", to: "by the way" },
      { from: "way", to: "path" },
    ];
    expect(applyReplacements("btw", rules)).toBe("by the way");
    expect(applyReplacements("one way", rules)).toBe("one path");
  });

  it("longest_phrase_wins", () => {
    const rules = [
      { from: "new", to: "NEW" },
      { from: "new york", to: "NYC" },
    ];
    expect(applyReplacements("I love New York and new things", rules)).toBe("I love NYC and NEW things");
  });

  it("matches_phrases_across_any_whitespace", () => {
    expect(applyReplacements("new  york", [{ from: "new york", to: "NYC" }])).toBe("NYC");
  });

  it("replacements_respect_hebrew_word_boundaries", () => {
    const rules = [{ from: "שלום", to: "היי" }];
    expect(applyReplacements("שלום לכולם", rules)).toBe("היי לכולם");
    // A prefix letter makes it a different word: never replace inside it
    expect(applyReplacements("והשלום שלומי", rules)).toBe("והשלום שלומי");
    expect(applyReplacements("אמרתי שלום.", rules)).toBe("אמרתי היי.");
  });

  it("newline_escape", () => {
    expect(applyReplacements("hello new line world", [{ from: "new line", to: "\\n" }])).toBe("hello \n world");
  });

  it("empty_replacement_removes_word_cleanly", () => {
    expect(applyReplacements("so um I think um", [{ from: "um", to: "" }])).toBe("so I think");
  });

  it("removal_only_touches_the_space_next_to_the_word", () => {
    const rules = [{ from: "um", to: "" }];
    expect(applyReplacements("um um hello", rules)).toBe("hello");
    expect(applyReplacements("so um, hello  world", rules)).toBe("so, hello  world");
    expect(applyReplacements("line one\n  indented um", rules)).toBe("line one\n  indented");
  });

  it("adjacent_matches_all_replace", () => {
    expect(applyReplacements("btw btw,btw", [{ from: "btw", to: "BTW" }])).toBe("BTW BTW,BTW");
  });

  it("dotted_capital_i_matches_itself", () => {
    expect(applyReplacements("İstanbul trip", [{ from: "İstanbul", to: "Istanbul" }])).toBe("Istanbul trip");
  });

  it("empty_or_blank_rules_are_ignored", () => {
    const rules = [
      { from: "", to: "x" },
      { from: "   ", to: "y" },
    ];
    expect(applyReplacements("keep  this", rules)).toBe("keep  this");
    expect(applyReplacements("keep", [])).toBe("keep");
  });

  it("regex_characters_in_rules_are_literal", () => {
    expect(applyReplacements("I use c++ and a.b", [{ from: "c++", to: "C++" }])).toBe("I use C++ and a.b");
    expect(applyReplacements("a.b axb", [{ from: "a.b", to: "AB" }])).toBe("AB axb");
    expect(applyReplacements("(x) [y]", [{ from: "(x)", to: "X" }])).toBe("X [y]");
  });

  it("first_rule_wins_for_duplicate_triggers", () => {
    const rules = [
      { from: "btw", to: "by the way" },
      { from: "BTW", to: "nope" },
    ];
    expect(applyReplacements("btw", rules)).toBe("by the way");
  });
});
