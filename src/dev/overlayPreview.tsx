// Dev-only: renders the recording overlay in one forced state over a fake desktop,
// for screenshots. /preview.html?overlay=<state>&theme=<theme>&style=glow|solid&bg=dark|light
// States: recording (silent), speaking, processing, translating, polishing, changing, copied, error, error-long
// &live=<words> shows the live preview line, &notice=<text> a notice (&tone=prompt), &badge=HE the language badge,
// &heard=<instruction> the heard instruction (with overlay=changing), &dev=1 the Developer mode glyph, &pasted=1 "Pasted".
// &mic=1 drives the equalizer from the real microphone (or Chrome's fake device).
// &fx=livewire|awakened shows an overlay theme instead of the equalizer. &timer=1 shows the timer.
import React, { useEffect } from "react";
import ReactDOM from "react-dom/client";
import { Overlay } from "../components/overlay/Overlay";
import { useAppStore, type OverlayTheme } from "../stores/appStore";
import { audioLevelMonitor } from "../lib/audioLevelMonitor";
import "../styles/globals.css";

const params = new URLSearchParams(location.search);
const state = params.get("overlay") || "recording";
const light = params.get("bg") === "light";
document.documentElement.setAttribute("data-theme", params.get("theme") || "lunar");

function Harness() {
  const s = useAppStore();
  useEffect(() => {
    s.resetRecording();
    s.setRecordingDuration(14_000);
    if (state === "recording" || state === "speaking") s.setRecording(true);
    if (state === "speaking") s.setIsSpeaking(true);
    if (state === "translating") s.setAiTask("translating");
    if (state === "polishing") s.setAiTask("polishing");
    if (state === "changing") s.setAiTask("changing");
    if (params.get("mic") === "1") {
      audioLevelMonitor.init().then(() => audioLevelMonitor.start(s.setIsSpeaking));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const error =
    state === "error"
      ? "Microphone permission denied"
      : state === "error-long"
        ? "Whisper model not downloaded — download it in Settings"
        : null;

  return (
    <div
      className="w-screen h-screen flex items-center justify-center"
      style={{
        background: light
          ? "linear-gradient(135deg, #f4f4f5 0%, #e0e7ff 100%)"
          : "linear-gradient(135deg, #1e293b 0%, #0f172a 60%, #312e81 100%)",
      }}
    >
      <div className="absolute inset-x-10 top-8 space-y-2 text-sm leading-relaxed" style={{ color: light ? "#3f3f46" : "#94a3b8" }}>
        <p>Re: Thursday planning. I went through the notes from last week and pulled out the open items.</p>
        <p>The release can go out once the macOS build is verified on both architectures.</p>
      </div>
      <div className="w-[300px] h-[80px] relative">
        <Overlay devMode devShowCopied={state === "copied"} devErrorMsg={error} devOverlayTheme={(params.get("fx") as OverlayTheme) || "equalizer"} devShowTimer={params.get("timer") === "1"} devNotice={params.get("notice")} devLiveText={params.get("live") ?? ""} devLangBadge={params.get("badge")} devNoticeTone={params.get("tone") === "prompt" ? "prompt" : "warn"} devHeard={params.get("heard") ?? ""} devDeveloper={params.get("dev") === "1"} devPasted={params.get("pasted") === "1"} />
      </div>
    </div>
  );
}

export function mountOverlayPreview() {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <Harness />
    </React.StrictMode>,
  );
}
