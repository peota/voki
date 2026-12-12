import { describe, expect, it } from "vitest";
import { parseNotes, updateErrorMessage, whenChecked } from "./updates";

describe("update errors in plain words", () => {
  it("names the cause", () => {
    expect(updateErrorMessage("error sending request for url (https://github.com/...)", "check")).toMatch(/Couldn't reach the update server/);
    expect(updateErrorMessage("Could not fetch a valid release JSON from the remote", "check")).toMatch(/Couldn't reach/);
    expect(updateErrorMessage("error decoding response body: connection reset", "download")).toMatch(/download stopped/);
    expect(updateErrorMessage("signature verification failed", "download")).toMatch(/didn't verify/);
    expect(updateErrorMessage("There is not enough space on the disk. (os error 112)", "download")).toMatch(/disk space/);
  });

  it("falls back per step", () => {
    expect(updateErrorMessage("something odd", "check")).toBe("Couldn't check for updates. Try again later.");
    expect(updateErrorMessage("something odd", "install")).toMatch(/didn't install/);
  });
});

describe("last checked", () => {
  it("says when, in words", () => {
    const now = new Date(2026, 11, 12, 15, 0).getTime();
    expect(whenChecked(new Date(2026, 11, 12, 10, 14).getTime(), now)).toMatch(/^today at /);
    expect(whenChecked(new Date(2026, 11, 11, 23, 0).getTime(), now)).toMatch(/^yesterday at /);
    expect(whenChecked(new Date(2026, 11, 9, 9, 0).getTime(), now)).toBe("3 days ago");
  });
});

describe("release notes", () => {
  it("reads the markdown GitHub releases use", () => {
    const blocks = parseNotes("## New\n- **Faster** startup\n* See [the docs](https://example.com/docs)\n\nPlain `code` line");
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "item", "item", "text"]);
    expect(blocks[1].parts).toEqual([{ text: "Faster", bold: true }, { text: " startup" }]);
    expect(blocks[2].parts[1]).toEqual({ text: "the docs", href: "https://example.com/docs" });
    expect(blocks[3].parts.map((p) => p.text).join("")).toBe("Plain code line");
  });

  it("never makes a link out of anything but http(s)", () => {
    expect(parseNotes("[x](javascript:alert(1))")[0].parts).toEqual([{ text: "[x](javascript:alert(1))" }]);
  });
});
