import { invoke } from "@tauri-apps/api/core";

export interface SttCallbacks {
  onPartialTranscript: (text: string) => void;
  onFinalTranscript: (text: string) => void;
  onError: (error: string) => void;
}

export interface SttEngine {
  start(callbacks: SttCallbacks): Promise<void>;
  stop(): Promise<string>;
  isAvailable(): Promise<boolean>;
}

/** Languages you can dictate in (Settings → Speech). */
export const SPEECH_LANGUAGES = [
  { value: "en", label: "English" },
  { value: "he", label: "Hebrew" },
  { value: "es", label: "Spanish" },
  { value: "fr", label: "French" },
  { value: "de", label: "German" },
  { value: "pt", label: "Portuguese" },
  { value: "ja", label: "Japanese" },
  { value: "ko", label: "Korean" },
  { value: "zh", label: "Chinese" },
  { value: "ar", label: "Arabic" },
];

export interface WhisperModelInfo {
  id: string;
  name: string;
  size_label: string;
  /** Short hint, e.g. which language the model is tuned for. */
  note: string | null;
  downloaded: boolean;
}

/** Payload of the `whisper-download-progress` event. `total` is 0 if unknown. */
export interface WhisperDownloadProgress {
  id: string;
  downloaded: number;
  total: number;
}

export async function isWhisperReady(model: string = "base"): Promise<boolean> {
  return invoke<boolean>("whisper_is_ready", { model });
}

export async function downloadWhisperModel(model: string = "base"): Promise<void> {
  return invoke("whisper_download_model", { model });
}

export async function listWhisperModels(): Promise<WhisperModelInfo[]> {
  return invoke<WhisperModelInfo[]>("whisper_list_models");
}

export async function deleteWhisperModel(model: string): Promise<void> {
  return invoke("whisper_delete_model", { model });
}
