import { useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useDeepgram } from "./useDeepgram";
import { loadSettingsFromDisk } from "./useSettings";
import { defaultSettings, type SttEngine } from "../stores/appStore";
import { SYSTEM_DEFAULT_MIC, type MicFallback } from "../lib/mic";
import { deepgramKeyterms, normalizeVocabulary } from "../lib/vocabulary";
import { deepgramPlan, type StartLanguage } from "../lib/languages";

/** A finished transcription and what made it (for history). */
export interface SttResult {
  text: string;
  /** Local engine: the audio Rust keeps for History → Retry. */
  audioId: string | null;
  engine: SttEngine;
  model: string | null;
  language: string;
}

export function useSpeechToText() {
  const deepgram = useDeepgram();
  // Track which engine was used to start, so stop() uses the same one
  const activeEngineRef = useRef<"cloud" | "local">(defaultSettings.sttEngine);
  const diskSettingsRef = useRef<Awaited<ReturnType<typeof loadSettingsFromDisk>>>(null);

  // The language Rust chose at hotkey press, for stop()
  const startLanguageRef = useRef<StartLanguage | null>(null);

  /**
   * Resolves with the reason when the chosen microphone couldn't be used, and
   * a note when the cloud engine couldn't use the chosen language.
   */
  const start = useCallback(async (language: StartLanguage | null = null): Promise<{ micFallback?: MicFallback; languageNote?: string }> => {
    // Read fresh settings from disk once (cross-window safe)
    const diskSettings = await loadSettingsFromDisk();
    diskSettingsRef.current = diskSettings;
    startLanguageRef.current = language;
    // Same default as Rust and the settings store
    const engine = diskSettings?.sttEngine || defaultSettings.sttEngine;
    activeEngineRef.current = engine;

    if (engine === "cloud") {
      const s = diskSettings ?? defaultSettings;
      const plan = deepgramPlan(s.languages, s.languageMode, language?.language ?? null);
      const micFallback = await deepgram.start({
        apiKey: s.deepgramApiKey || "",
        plan,
        microphone: s.microphone ?? SYSTEM_DEFAULT_MIC,
        enablePreBuffer: s.enablePreBuffer || false,
        keyterms: deepgramKeyterms(s.vocabulary ?? []),
      });
      return { micFallback, languageNote: plan.note };
    }
    // Local Whisper: Rust started recording on the hotkey press itself, reports a
    // microphone fallback with recording-start, and is already loading the model
    return {};
  }, [deepgram]);

  const stop = useCallback(async (): Promise<SttResult> => {
    const s = diskSettingsRef.current ?? defaultSettings;
    const chosen = startLanguageRef.current;
    if (activeEngineRef.current === "cloud") {
      const { text, language } = await deepgram.stop();
      const plan = deepgramPlan(s.languages, s.languageMode, chosen?.language ?? null);
      // Hints bias Deepgram's detection but don't restrict it: a language that isn't mine counts as the main one
      const used = language && s.languages.includes(language) ? language : plan.language === "multi" ? s.languages[0] : plan.language;
      return { text, audioId: null, engine: "cloud", model: "nova-3", language: used };
    }
    // Local Whisper: stop recording, detect the language if asked, transcribe
    const result = await invoke<{ text: string; audioId: string | null; language: string; model: string }>(
      "whisper_stop_and_transcribe",
      {
        language: chosen ? chosen.language : s.languages[0],
        hint: chosen?.hint ?? s.languages[0],
        languages: s.languages,
        vocabulary: normalizeVocabulary(s.vocabulary ?? []),
      },
    );
    return { text: result.text, audioId: result.audioId, engine: "local", model: result.model, language: result.language };
  }, [deepgram]);

  /** Abandon the dictation in progress. Local recordings are already dropped by Rust. */
  const cancel = useCallback(() => {
    if (activeEngineRef.current === "cloud") deepgram.cancel();
  }, [deepgram]);

  return { start, stop, cancel };
}
