import { create } from "zustand";
import { SYSTEM_DEFAULT_MIC, type MicrophoneChoice } from "../lib/mic";
import type { ReplacementRule } from "../lib/replacements";
import type { LanguageMode } from "../lib/languages";
import type { CheckId } from "../lib/diagnostics";

export type SttEngine = "cloud" | "local";
export type HotkeyMode = "hold" | "toggle";
// The color of the app and the overlay, applied as the data-theme attribute (Settings → Appearance → Color);
// the palettes are COLORS in src/lib/colors.ts
export type Theme = "ember" | "kitsune" | "royalgold" | "jade" | "lunar" | "vaporwave" | "sakura";
export const THEMES: Theme[] = ["ember", "kitsune", "royalgold", "jade", "lunar", "vaporwave", "sakura"];
// What the recording pill shows (Settings → Appearance → Theme): the equalizer, or an effect from src/lib/special
export type OverlayTheme = "equalizer" | "livewire" | "awakened" | "mangaeye" | "particleglobe" | "kicharge";
export const OVERLAY_THEMES: OverlayTheme[] = ["equalizer", "livewire", "awakened", "mangaeye", "particleglobe", "kicharge"];

/** AI cleanup of each dictation: none, light (punctuation, fillers), or a rewrite in the writing style. */
export type AiMode = "literal" | "light" | "rewrite";
export type AiPreset = "openai" | "ollama" | "lmstudio" | "custom";
/** An OpenAI-compatible chat server, used for AI cleanup and translation. */
export interface AiProvider {
  preset: AiPreset;
  /** e.g. https://api.openai.com/v1 or http://localhost:11434/v1 */
  baseUrl: string;
  model: string;
  /** Optional for local servers. */
  apiKey: string;
}
/** Where Developer mode is on: nowhere, in code editors and terminals, or in every app. */
export type DeveloperMode = "off" | "editors" | "everywhere";

/** Overrides for dictations into one app (Settings → Apps). Unset fields use the global settings. */
export interface AppRule {
  /** The app's id: the executable name on Windows ("code.exe"), the bundle id on macOS. */
  app: string;
  /** Shown in Settings ("VS Code"). */
  name: string;
  aiMode?: AiMode;
  writingStyle?: string;
  translate?: boolean;
  developer?: boolean;
}

/** How long dictation history is kept on disk ("never": this session only, in memory). */
export type HistoryRetention = "never" | "24h" | "7d" | "30d" | "forever";

export interface AppSettings {
  hotkey: string;
  hotkeyMode: HotkeyMode;
  deepgramApiKey: string;
  sttEngine: SttEngine;
  autoPaste: boolean;
  /** After an auto-paste, put back what was on the clipboard before. */
  restoreClipboard: boolean;
  /**
   * Optional override, in ms: how long to wait for the paste before giving up
   * (Windows) or before restoring (macOS). Not shown in Settings; 200-5000.
   */
  clipboardRestoreMs?: number;
  /** The main language, always `languages[0]` (kept for older readers). */
  language: string;
  /** The languages the user speaks; the first is the main one. Never empty. */
  languages: string[];
  /** Languages found on this computer that Settings → Speech shouldn't suggest again. */
  hiddenLanguageSuggestions: string[];
  /** How each dictation's language is chosen. */
  languageMode: LanguageMode;
  /** A Whisper model per language (e.g. he → ivrit-turbo); others use `whisperModel`. */
  modelByLanguage: Record<string, string>;
  autoStart: boolean;
  /** The chosen microphone; all-empty = system default. */
  microphone: MicrophoneChoice;
  enablePreBuffer: boolean;
  whisperModel: string;
  keepModelLoaded: boolean;
  theme: Theme;
  overlayTheme: OverlayTheme;
  /** Off (the default): the recording pill drops the timer and the theme takes the whole pill. */
  showRecordingTime: boolean;
  focusMode: boolean;
  onboardingCompleted: boolean;
  /** AI cleanup mode; literal = no AI (translation may still use the provider). */
  aiMode: AiMode;
  aiProvider: AiProvider;
  translationEnabled: boolean;
  targetLanguage: string;
  writingStyle: string;
  customStylePrompt: string;
  /** Settings → Dictionary: applied to every transcript before translation. */
  replacements: ReplacementRule[];
  /** Settings → Dictionary: names and jargon, spelled the user's way. */
  vocabulary: string[];
  historyRetention: HistoryRetention;
  /** Look for updates at launch and every few hours (off: only when asked in About). */
  autoCheckUpdates: boolean;
  /** Pastes the last dictation again; "" = no hotkey. */
  pasteLastHotkey: string;
  /** Pastes the last dictation as it was before AI; "" = no hotkey. */
  pasteOriginalHotkey: string;
  /** Hold to say how to change the selected text; "" = no hotkey. */
  transformHotkey: string;
  /** Spoken symbols and case commands, no automatic capital/period, one line in terminals. */
  developerMode: DeveloperMode;
  /** Per-app overrides (Settings → Apps). */
  appRules: AppRule[];
  /** Show the words in the overlay while you speak. */
  livePreview: boolean;
  /** Apps dictated into lately, newest first, for picking a rule's app (Settings → Apps). */
  recentApps: { id: string; name: string }[];
  /** The feature tour was finished or skipped once (onboarding or About). */
  tourSeen: boolean;
  /** The last test dictation: when, and the first check it left failed (null = all passed). Never run = null. */
  dictationCheck: { at: number; failed: CheckId | null } | null;
}

interface RecordingState {
  isRecording: boolean;
  isSpeaking: boolean;
  finalTranscript: string;
  recordingDuration: number;
  isProcessing: boolean;
  /** What the AI is doing after transcription, or null. */
  aiTask: "polishing" | "translating" | "changing" | null;
}

interface AppState extends RecordingState {
  settings: AppSettings;
  settingsLoaded: boolean;

  // Recording actions
  setRecording: (recording: boolean) => void;
  setIsSpeaking: (speaking: boolean) => void;
  setFinalTranscript: (text: string) => void;
  setRecordingDuration: (duration: number) => void;
  setProcessing: (processing: boolean) => void;
  setAiTask: (task: "polishing" | "translating" | "changing" | null) => void;
  resetRecording: () => void;

  // Settings actions
  setSettings: (settings: Partial<AppSettings>) => void;
  setSettingsLoaded: (loaded: boolean) => void;
}

export const defaultSettings: AppSettings = {
  hotkey: "Ctrl+Shift+Space",
  hotkeyMode: "hold",
  deepgramApiKey: "",
  sttEngine: "local",
  autoPaste: true,
  restoreClipboard: true,
  language: "en",
  languages: ["en"],
  hiddenLanguageSuggestions: [],
  languageMode: "fixed",
  modelByLanguage: {},
  autoStart: false,
  microphone: SYSTEM_DEFAULT_MIC,
  enablePreBuffer: false,
  whisperModel: "small",
  keepModelLoaded: false,
  theme: "lunar",
  overlayTheme: "equalizer",
  showRecordingTime: false,
  focusMode: false,
  onboardingCompleted: false,
  aiMode: "literal",
  aiProvider: { preset: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", apiKey: "" },
  translationEnabled: false,
  targetLanguage: "en",
  writingStyle: "none",
  customStylePrompt: "",
  replacements: [],
  vocabulary: [],
  historyRetention: "7d",
  autoCheckUpdates: true,
  pasteLastHotkey: "",
  pasteOriginalHotkey: "",
  transformHotkey: "",
  developerMode: "off",
  appRules: [],
  livePreview: false,
  recentApps: [],
  tourSeen: false,
  dictationCheck: null,
};

export const useAppStore = create<AppState>((set) => ({
  // Recording state
  isRecording: false,
  isSpeaking: false,
  finalTranscript: "",
  recordingDuration: 0,
  isProcessing: false,
  aiTask: null,

  // Settings state
  settings: defaultSettings,
  settingsLoaded: false,

  // Recording actions
  setRecording: (recording) => set({ isRecording: recording }),
  setIsSpeaking: (speaking) => set({ isSpeaking: speaking }),
  setFinalTranscript: (text) => set({ finalTranscript: text }),
  setRecordingDuration: (duration) => set({ recordingDuration: duration }),
  setProcessing: (processing) => set({ isProcessing: processing }),
  setAiTask: (task) => set({ aiTask: task }),
  resetRecording: () =>
    set({
      isRecording: false,
      isSpeaking: false,
      finalTranscript: "",
      recordingDuration: 0,
      isProcessing: false,
      aiTask: null,
    }),

  // Settings actions
  setSettings: (newSettings) =>
    set((state) => ({
      settings: { ...state.settings, ...newSettings },
    })),
  setSettingsLoaded: (loaded) => set({ settingsLoaded: loaded }),
}));
