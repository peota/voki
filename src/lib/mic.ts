import { log } from "./logger";

/**
 * The microphone the user picked. `id` is the native device id (cpal: a WASAPI
 * endpoint id or a CoreAudio UID) that the local engine records from; the
 * WebView can't see native ids, so the cloud engine and the level meter use
 * `webviewId` and fall back to matching `label`. All empty = system default.
 */
export interface MicrophoneChoice {
  id: string;
  label: string;
  webviewId: string;
}

export const SYSTEM_DEFAULT_MIC: MicrophoneChoice = { id: "", label: "", webviewId: "" };

export interface MicFallback {
  reason: "missing" | "ambiguous";
  /** How many devices share the name (ambiguous), 0 when missing. */
  count: number;
}

/** Native input device, as listed by the `list_input_devices` command. */
export interface NativeInputDevice {
  id: string;
  label: string;
  is_default: boolean;
}

/**
 * Lowercase, collapse spaces, and drop the " (046d:0aaa)" USB vendor:product
 * suffix Chromium/WebView2 add, so WebView labels compare with OS device names.
 */
export function normalizeLabel(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/ \([0-9a-f]{4}:[0-9a-f]{4}\)$/, "");
}

/**
 * Which WebView device to open for the user's choice. Never picks one of
 * several devices that share a name: that reports `ambiguous` and the caller
 * uses the system default.
 */
export function resolveWebviewDevice(
  devices: { deviceId: string; label: string }[],
  choice: Pick<MicrophoneChoice, "label" | "webviewId">,
): { deviceId?: string; fallback?: MicFallback } {
  if (!choice.label.trim() && !choice.webviewId) return {};
  if (choice.webviewId && devices.some((d) => d.deviceId === choice.webviewId)) {
    return { deviceId: choice.webviewId };
  }
  // Without mic permission the WebView hides labels: nothing to match against
  if (devices.every((d) => !d.label)) return {};
  const wanted = normalizeLabel(choice.label);
  const matches = wanted ? devices.filter((d) => normalizeLabel(d.label) === wanted) : [];
  if (matches.length === 1) return { deviceId: matches[0].deviceId };
  if (matches.length > 1) return { fallback: { reason: "ambiguous", count: matches.length } };
  return { fallback: { reason: "missing", count: 0 } };
}

/** Chromium's stand-ins for "whatever the OS default is", not real devices. */
export function isWebviewPseudoDevice(deviceId: string): boolean {
  return deviceId === "default" || deviceId === "communications";
}

/** The native device with this name, or "" when no single device has it. */
export function nativeIdForLabel(devices: NativeInputDevice[], label: string): string {
  const wanted = normalizeLabel(label);
  const matches = wanted ? devices.filter((d) => normalizeLabel(d.label) === wanted) : [];
  return matches.length === 1 ? matches[0].id : "";
}

/**
 * Settings saved before native ids hold only a WebView deviceId. Look up its
 * name, then the native device of that name. Returns null when nothing can be
 * learned yet (no mic permission, so the WebView hides names).
 */
export async function upgradeLegacyChoice(
  choice: MicrophoneChoice,
  listNative: () => Promise<NativeInputDevice[]>,
): Promise<MicrophoneChoice | null> {
  if (choice.id || choice.label || !choice.webviewId) return null;
  if (isWebviewPseudoDevice(choice.webviewId)) return SYSTEM_DEFAULT_MIC;
  const devices = await navigator.mediaDevices.enumerateDevices();
  const label = devices.find((d) => d.kind === "audioinput" && d.deviceId === choice.webviewId)?.label;
  if (!label) return null;
  return { ...choice, label, id: nativeIdForLabel(await listNative(), label) };
}

/** The message shown in the overlay when the chosen microphone can't be used. */
export function micFallbackMessage(label: string, fallback: MicFallback): string {
  return fallback.reason === "ambiguous"
    ? `${fallback.count} microphones are named "${label}". Using the default; choose again in Settings`
    : "Selected microphone unavailable. Using the default";
}

/**
 * getUserMedia for the user's microphone choice. Falls back to the system
 * default (and reports why) when the device is gone or can't be told apart.
 */
export async function openMic(
  base: MediaTrackConstraints,
  choice: MicrophoneChoice,
): Promise<{ stream: MediaStream; fallback?: MicFallback }> {
  let devices: MediaDeviceInfo[] = [];
  try {
    devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
  } catch (err) {
    log.warn("Mic", "enumerateDevices failed:", err);
  }
  const { deviceId, fallback } = resolveWebviewDevice(devices, choice);
  if (deviceId) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: deviceId } } });
      return { stream };
    } catch (err: any) {
      if (err?.name !== "OverconstrainedError" && err?.name !== "NotFoundError") throw err;
      log.warn("Mic", "Selected device vanished, using the default:", err?.name);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: base });
      return { stream, fallback: { reason: "missing", count: 0 } };
    }
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: base });
  return { stream, fallback };
}
