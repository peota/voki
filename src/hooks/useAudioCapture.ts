import { useRef, useCallback, useState } from "react";
import { log } from "../lib/logger";
import { openMic, SYSTEM_DEFAULT_MIC, type MicFallback, type MicrophoneChoice } from "../lib/mic";

interface AudioCaptureOptions {
  onDataAvailable: (data: Blob) => void;
  timeslice?: number;
}

export function useAudioCapture({ onDataAvailable, timeslice = 100 }: AudioCaptureOptions) {
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);

  const startCapture = useCallback(async (choice: MicrophoneChoice = SYSTEM_DEFAULT_MIC): Promise<MicFallback | undefined> => {
    try {
      const { stream, fallback } = await openMic(
        { echoCancellation: true, noiseSuppression: true, sampleRate: 16000 },
        choice,
      );
      streamRef.current = stream;

      const track = stream.getAudioTracks()[0];
      log.debug("AudioCapture", "Using device:", track?.label || "unknown");

      const mediaRecorder = new MediaRecorder(stream, {
        mimeType: "audio/webm;codecs=opus",
      });

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          onDataAvailable(event.data);
        }
      };

      mediaRecorderRef.current = mediaRecorder;
      mediaRecorder.start(timeslice);
      setIsCapturing(true);
      log.debug("AudioCapture", "Recording started");
      return fallback;
    } catch (err) {
      log.error("AudioCapture", "Failed to start:", err);
      throw err;
    }
  }, [onDataAvailable, timeslice]);

  const stopCapture = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
      log.debug("AudioCapture", "MediaRecorder stopped");
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    mediaRecorderRef.current = null;
    setIsCapturing(false);
  }, []);

  return { startCapture, stopCapture, isCapturing };
}
