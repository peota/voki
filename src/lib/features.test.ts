import { describe, expect, it } from "vitest";
import { defaultSettings, type AppSettings } from "../stores/appStore";
import { cleanupExample, compareVersions, FEATURES, featuresSince, tourFeatures, type FeatureId } from "./features";

const s = (over: Partial<AppSettings>) => ({ ...defaultSettings, ...over });
const ids = (list: { id: FeatureId }[]) => list.map((f) => f.id);
const feature = (id: FeatureId) => FEATURES.find((f) => f.id === id)!;
const ollama = { preset: "ollama" as const, baseUrl: "http://localhost:11434/v1", model: "qwen", apiKey: "" };

describe("features", () => {
  it("the tour runs words, cleanup, Developer mode, then changing text, on Windows and macOS", () => {
    const order: FeatureId[] = ["words", "cleanup", "developer", "transform"];
    const ready = s({ aiProvider: ollama });
    expect(ids(tourFeatures({ mac: false, version: "1.1.0" }, ready))).toEqual(order);
    expect(ids(tourFeatures({ mac: true, version: "1.1.0" }, ready))).toEqual(order);
    expect(feature("developer").title).toBe("Dictating code");
  });

  it("without AI the transform card is left out and the tour ends on cleanup", () => {
    // A new install: OpenAI preset with no key
    expect(ids(tourFeatures({ mac: false, version: "1.1.0" }, defaultSettings))).toEqual(["words", "cleanup", "developer"]);
    // Setting up a local AI on the cleanup card brings it back, at the end
    const after = tourFeatures({ mac: false, version: "1.1.0" }, s({ aiProvider: ollama }));
    expect(after[after.length - 1].id).toBe("transform");
    expect(after).toHaveLength(4);
    // Esc and paste-last moved to Try it: no card for them
    expect(FEATURES.some((f) => (f.id as string) === "cancel")).toBe(false);
  });

  it("done() reflects configured settings", () => {
    // Nothing is set up on a new install
    for (const f of FEATURES) expect(f.done(defaultSettings), f.id).toBe(false);

    expect(feature("words").done(s({ vocabulary: ["Kubernetes"] }))).toBe(true);

    // Cleanup needs a mode and a provider that can make requests
    expect(feature("cleanup").done(s({ aiMode: "light", aiProvider: ollama }))).toBe(true);
    expect(feature("cleanup").done(s({ aiMode: "light" }))).toBe(false); // OpenAI without a key
    expect(feature("cleanup").done(s({ aiMode: "literal", aiProvider: ollama }))).toBe(false);

    expect(feature("transform").done(s({ transformHotkey: "Ctrl+Alt+Space", aiProvider: ollama }))).toBe(true);
    expect(feature("transform").done(s({ transformHotkey: "Ctrl+Alt+Space" }))).toBe(false);

    expect(feature("developer").done(s({ developerMode: "editors" }))).toBe(true);
    expect(feature("developer").done(s({ appRules: [{ app: "code.exe", name: "VS Code", aiMode: "light" }] }))).toBe(true);
  });

  it("featuresSince skips features older than the version updated from", () => {
    const ctx = { mac: false, version: "1.2.0" };
    expect(ids(featuresSince("1.0.5", ctx))).toEqual(ids(FEATURES));
    expect(featuresSince("1.1.0", ctx)).toEqual([]);
    expect(featuresSince("1.1.3", ctx)).toEqual([]);
    // No known previous version: nothing counts as new
    expect(featuresSince(undefined, ctx)).toEqual([]);
    expect(featuresSince("abc", ctx)).toEqual([]);
    // Never a feature this build doesn't have yet
    expect(featuresSince("1.0.5", { mac: false, version: "1.0.9" })).toEqual([]);
  });

  it("compareVersions orders 1.10.0 after 1.9.0", () => {
    expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.9.0", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("1.1", "1.1.0")).toBe(0);
    expect(compareVersions("v2.0.0", "1.99.99")).toBeGreaterThan(0);
  });

  it("cleanupExample returns the three mock sentences", () => {
    expect(cleanupExample("literal")).toBe("so um I think we should uh ship it monday after the the review");
    expect(cleanupExample("light")).toBe("So I think we should ship it Monday, after the review.");
    expect(cleanupExample("rewrite")).toBe("Let's ship on Monday, once the review is done.");
  });
});
