import { useState, useEffect } from "react";
import { Overlay } from "./Overlay";
import { useAppStore, type Theme } from "../../stores/appStore";
import { COLORS } from "../../lib/colors";

type DevState = "recording" | "processing" | "result" | "error";

const STATES: { value: DevState; label: string }[] = [
  { value: "recording", label: "Recording" },
  { value: "processing", label: "Processing" },
  { value: "result", label: "Copied!" },
  { value: "error", label: "Error" },
];

const MOCK_TRANSCRIPT = "The quick brown fox jumps over the lazy dog";

const DEV_THEMES: { id: Theme; color: string }[] = COLORS.map((c) => ({ id: c.id, color: c.accent }));

const ERROR_MESSAGES = [
  "No API key configured",
  "Microphone permission denied",
  "No microphone found",
  "Microphone is busy or unavailable",
  "Selected microphone not found",
  "Connection failed — check network",
];

export function OverlayDevHarness() {
  const [state, setState] = useState<DevState>("recording");
  const [errorIdx, setErrorIdx] = useState(0);
  const {
    setRecording,
    setFinalTranscript,
    setRecordingDuration,
    resetRecording,
  } = useAppStore();

  // Drive Zustand state based on selected dev state
  useEffect(() => {
    resetRecording();

    switch (state) {
      case "recording":
        setRecording(true);
        break;
      case "processing":
        setRecording(false);
        break;
      case "result":
        setRecording(false);
        setFinalTranscript(MOCK_TRANSCRIPT);
        break;
      case "error":
        setRecording(true);
        break;
    }
  }, [state, setRecording, setFinalTranscript, resetRecording]);

  // Fake timer for recording states
  useEffect(() => {
    if (state === "recording") {
      const t0 = Date.now();
      const t = setInterval(() => setRecordingDuration(Date.now() - t0), 100);
      return () => clearInterval(t);
    }
  }, [state, setRecordingDuration]);

  return (
    <div className="min-h-screen bg-dark-base flex flex-col items-center justify-center gap-8 p-6">
      <div className="flex flex-wrap gap-2 justify-center">
        {STATES.map((s) => (
          <button
            key={s.value}
            onClick={() => {
              if (s.value === "error" && state === "error") {
                setErrorIdx((i) => (i + 1) % ERROR_MESSAGES.length);
              }
              setState(s.value);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              state === s.value
                ? "bg-accent text-white"
                : "bg-white/5 text-zinc-400 hover:bg-white/10"
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div className="flex gap-2 justify-center">
        {DEV_THEMES.map((t) => (
          <button
            key={t.id}
            onClick={() => document.documentElement.setAttribute("data-theme", t.id)}
            className="w-5 h-5 rounded-full transition-transform hover:scale-125"
            style={{ backgroundColor: t.color }}
            title={t.id}
          />
        ))}
      </div>

      <div className="w-[400px] h-[140px]">
        <Overlay
          devMode
          devShowCopied={state === "result"}
          devErrorMsg={state === "error" ? ERROR_MESSAGES[errorIdx] : null}
        />
      </div>

      <p className="text-xs text-zinc-600">
        VITE_DEV_OVERLAY mode — edit overlay components with HMR
      </p>
    </div>
  );
}
