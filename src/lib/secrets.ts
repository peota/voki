import { invoke } from "@tauri-apps/api/core";
import type { AppSettings } from "../stores/appStore";
import { log } from "./logger";

/** The API keys Voki keeps, by their name in the credential store. */
export interface Secrets {
  deepgram: string;
  ai: string;
}

/** The keys in a settings object. */
export function secretsOf(s: Partial<AppSettings>): Secrets {
  return { deepgram: s.deepgramApiKey ?? "", ai: s.aiProvider?.apiKey ?? "" };
}

/** Settings with the keys removed, for writing settings.json. */
export function withoutSecrets<T extends Partial<AppSettings>>(s: T): T {
  const out = { ...s };
  if ("deepgramApiKey" in out) out.deepgramApiKey = "";
  if (out.aiProvider) out.aiProvider = { ...out.aiProvider, apiKey: "" };
  return out;
}

/** Settings with keys from the credential store; a key it doesn't have keeps the file's value. */
export function withSecrets<T extends Partial<AppSettings>>(s: T, stored: Partial<Secrets>): T {
  const out = { ...s };
  if (stored.deepgram) out.deepgramApiKey = stored.deepgram;
  if (stored.ai && out.aiProvider) out.aiProvider = { ...out.aiProvider, apiKey: stored.ai };
  return out;
}

let supported: Promise<boolean> | null = null;

/** Windows keeps keys in Credential Manager; elsewhere they stay in settings.json. */
export function secretsSupported(): Promise<boolean> {
  supported ??= invoke<boolean>("secrets_supported").catch(() => false);
  return supported;
}

export async function readSecrets(): Promise<Partial<Secrets> | null> {
  try {
    return await invoke<Partial<Secrets>>("secrets_get");
  } catch (e) {
    log.warn("Secrets", "Credential store not readable:", e);
    return null;
  }
}

/** Store one key ("" removes it). False if the store refused. */
export async function writeSecret(name: keyof Secrets, value: string): Promise<boolean> {
  try {
    await invoke("secret_set", { name, value });
    return true;
  } catch (e) {
    log.warn("Secrets", `Couldn't store the ${name} key:`, e);
    return false;
  }
}

/**
 * Keys found in settings.json are moved to the credential store. Returns the
 * names that moved; only those may be blanked in the file.
 */
export async function moveSecretsFromFile(saved: Partial<AppSettings>): Promise<(keyof Secrets)[]> {
  const found = secretsOf(saved);
  const moved: (keyof Secrets)[] = [];
  for (const name of ["deepgram", "ai"] as const) {
    if (found[name] && (await writeSecret(name, found[name]))) moved.push(name);
  }
  return moved;
}
