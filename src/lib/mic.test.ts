import { describe, expect, it } from "vitest";
import { isWebviewPseudoDevice, nativeIdForLabel, normalizeLabel, resolveWebviewDevice } from "./mic";

const dev = (deviceId: string, label: string) => ({ deviceId, label });

describe("normalizeLabel", () => {
  it("strips the USB id Chromium appends and ignores case and spacing", () => {
    expect(normalizeLabel("Microphone (Yeti)  (046d:0aaa)")).toBe(normalizeLabel("microphone (yeti)"));
  });
});

describe("resolveWebviewDevice", () => {
  const devices = [dev("a", "Microphone (Realtek)"), dev("b", "Headset (Jabra) (0b0e:245d)")];

  it("empty selection is the system default", () => {
    expect(resolveWebviewDevice(devices, { label: "", webviewId: "" })).toEqual({});
  });

  it("a saved device id that is still present wins", () => {
    expect(resolveWebviewDevice(devices, { label: "Something renamed", webviewId: "b" })).toEqual({ deviceId: "b" });
  });

  it("a missing id falls back to a unique label match", () => {
    expect(resolveWebviewDevice(devices, { label: "Headset (Jabra)", webviewId: "gone" })).toEqual({ deviceId: "b" });
  });

  it("never picks one of several devices with the same name", () => {
    const twins = [dev("x", "USB Mic"), dev("y", "USB Mic"), dev("z", "Other")];
    expect(resolveWebviewDevice(twins, { label: "USB Mic", webviewId: "" })).toEqual({
      fallback: { reason: "ambiguous", count: 2 },
    });
  });

  it("the saved webview id disambiguates duplicates", () => {
    const twins = [dev("x", "USB Mic"), dev("y", "USB Mic")];
    expect(resolveWebviewDevice(twins, { label: "USB Mic", webviewId: "y" })).toEqual({ deviceId: "y" });
  });

  it("an unplugged device falls back to the default and says so", () => {
    expect(resolveWebviewDevice(devices, { label: "Yeti", webviewId: "q" })).toEqual({
      fallback: { reason: "missing", count: 0 },
    });
  });

  it("without labels (no mic permission yet) it uses the default quietly", () => {
    const unlabeled = [dev("a", ""), dev("b", "")];
    expect(resolveWebviewDevice(unlabeled, { label: "Yeti", webviewId: "q" })).toEqual({});
  });
});

describe("nativeIdForLabel", () => {
  const native = (id: string, label: string) => ({ id, label, is_default: false });

  it("finds the native device with the same name", () => {
    expect(nativeIdForLabel([native("wasapi:1", "Microphone (Yeti)")], "Microphone (Yeti) (046d:0aaa)")).toBe("wasapi:1");
  });

  it("returns nothing when the name is shared or absent", () => {
    const twins = [native("wasapi:1", "USB Mic"), native("wasapi:2", "USB Mic")];
    expect(nativeIdForLabel(twins, "USB Mic")).toBe("");
    expect(nativeIdForLabel(twins, "Yeti")).toBe("");
  });
});

describe("legacy WebView pseudo-devices", () => {
  it("'default' and 'communications' are the system default, not a device", () => {
    expect(isWebviewPseudoDevice("default")).toBe(true);
    expect(isWebviewPseudoDevice("communications")).toBe(true);
    expect(isWebviewPseudoDevice("3f9c1a")).toBe(false);
  });
});
