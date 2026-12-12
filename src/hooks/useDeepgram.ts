import { useCallback } from "react";
import { deepgramConnection, liveTranscript } from "../lib/deepgramConnection";
import { pcmCapture } from "../lib/pcmCapture";
import { useAudioCapture } from "./useAudioCapture";
import { useAppStore } from "../stores/appStore";
import { log } from "../lib/logger";
import type { MicFallback, MicrophoneChoice } from "../lib/mic";
import type { DeepgramPlan } from "../lib/languages";

export interface DeepgramStartOpts {
  apiKey: string;
  plan: DeepgramPlan;
  microphone: MicrophoneChoice;
  enablePreBuffer: boolean;
  /** Personal vocabulary, already capped (`deepgramKeyterms`). */
  keyterms: string[];
}

export function useDeepgram() {
  const { setFinalTranscript } = useAppStore();

  const onDataAvailable = useCallback((data: Blob) => {
    data.arrayBuffer().then((buf) => deepgramConnection.sendAudio(buf));
  }, []);

  const { startCapture, stopCapture } = useAudioCapture({ onDataAvailable });

  /** Resolves with the reason when the chosen microphone couldn't be used. */
  const start = useCallback(async (opts: DeepgramStartOpts): Promise<MicFallback | undefined> => {
    const { apiKey, plan, microphone, enablePreBuffer, keyterms } = opts;
    let fallback: MicFallback | undefined;
    const t0 = Date.now();
    log.debug("useDeepgram", "start() called");

    const encoding = enablePreBuffer ? "linear16" as const : "webm-opus" as const;

    if (enablePreBuffer) {
      // PCM mode: connect WS (may already be warm), then stream from ring buffer
      await deepgramConnection.ensureConnected(apiKey, plan, encoding, keyterms);
      log.debug("useDeepgram", `ensureConnected done (+${Date.now() - t0}ms)`);

      deepgramConnection.startSession({
        onPartialTranscript: (text) => liveTranscript.listener?.(text),
        onFinalTranscript: (text) => {
          setFinalTranscript(text);
          liveTranscript.listener?.(text);
        },
        onError: (error) => log.error("Deepgram", error),
      });

      if (!pcmCapture.isInitialized) {
        await pcmCapture.init(microphone);
        log.debug("useDeepgram", `pcmCapture.init done (+${Date.now() - t0}ms)`);
      }
      fallback = pcmCapture.fallback;
      pcmCapture.startStreaming((data) => deepgramConnection.sendAudio(data));
    } else {
      // Standard mode: parallelize WS connect + mic acquisition
      // Audio chunks arriving before WS opens are buffered automatically
      const connectPromise = deepgramConnection.ensureConnected(apiKey, plan, encoding, keyterms);
      const capturePromise = startCapture(microphone);

      [, fallback] = await Promise.all([connectPromise, capturePromise]);
      log.debug("useDeepgram", `WS + mic ready (+${Date.now() - t0}ms)`);

      deepgramConnection.startSession({
        onPartialTranscript: (text) => liveTranscript.listener?.(text),
        onFinalTranscript: (text) => {
          setFinalTranscript(text);
          liveTranscript.listener?.(text);
        },
        onError: (error) => log.error("Deepgram", error),
      });
    }

    log.debug("useDeepgram", `start() complete (+${Date.now() - t0}ms)`);
    return fallback;
  }, [startCapture, setFinalTranscript]);

  const stop = useCallback(async (): Promise<{ text: string; language: string | null }> => {
    const t0 = Date.now();
    log.debug("useDeepgram", "stop() called");

    pcmCapture.stopStreaming();
    stopCapture();
    log.debug("useDeepgram", `capture stopped (+${Date.now() - t0}ms)`);

    const { text, language } = await deepgramConnection.endSession();
    log.debug("useDeepgram", `endSession done (+${Date.now() - t0}ms), text="${text?.slice(0, 50) || "(empty)"}"`);

    return { text, language };
  }, [stopCapture]);

  /** Drop the recording: stop the mic and abandon the session without a transcript. */
  const cancel = useCallback(() => {
    pcmCapture.stopStreaming();
    stopCapture();
    deepgramConnection.cancelSession();
  }, [stopCapture]);

  return { start, stop, cancel };
}
