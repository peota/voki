import { log } from "./logger";
import { openMic, SYSTEM_DEFAULT_MIC, type MicFallback, type MicrophoneChoice } from "./mic";

const TARGET_SAMPLE_RATE = 16000;
const RING_BUFFER_SECONDS = 1.5;
const RING_BUFFER_SIZE = TARGET_SAMPLE_RATE * RING_BUFFER_SECONDS;

type AudioCallback = (data: ArrayBuffer) => void;

class PcmCapture {
  private audioContext: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;

  // Ring buffer of Int16 PCM at 16kHz
  private ringBuffer = new Int16Array(RING_BUFFER_SIZE);
  private writePos = 0;
  private samplesWritten = 0;

  private streamingCallback: AudioCallback | null = null;
  private initialized = false;
  private deviceKey = "";
  /** Set when init() couldn't use the chosen microphone. */
  fallback: MicFallback | undefined;

  private debug(msg: string) {
    log.debug("PcmCapture", msg);
  }

  /**
   * Acquire microphone and set up AudioContext + AudioWorklet.
   * The ring buffer starts filling immediately. Audio is NOT sent anywhere
   * until startStreaming() is called.
   */
  async init(choice: MicrophoneChoice = SYSTEM_DEFAULT_MIC): Promise<void> {
    const newDeviceKey = `${choice.id}|${choice.label}|${choice.webviewId}`;

    // Already initialized with same device
    if (this.initialized && this.deviceKey === newDeviceKey && this.audioContext) {
      this.debug("Already initialized, reusing");
      return;
    }

    // Different device or re-init needed
    if (this.initialized) {
      this.debug("Re-initializing with different device");
      this.dispose();
    }

    this.deviceKey = newDeviceKey;
    this.debug(`Initializing (device=${choice.label || "default"})`);

    const { stream, fallback } = await openMic({ echoCancellation: true, noiseSuppression: true }, choice);
    this.stream = stream;
    this.fallback = fallback;
    const track = this.stream.getAudioTracks()[0];
    this.debug(`Using device: ${track?.label || "unknown"}`);

    this.audioContext = new AudioContext();
    const nativeSampleRate = this.audioContext.sampleRate;
    this.debug(`Native sample rate: ${nativeSampleRate}`);

    await this.audioContext.audioWorklet.addModule("/pcmProcessor.js");

    this.sourceNode = this.audioContext.createMediaStreamSource(this.stream);
    this.workletNode = new AudioWorkletNode(
      this.audioContext,
      "pcm-processor"
    );

    // Downsample ratio: pick every Nth sample
    const decimationFactor = Math.round(nativeSampleRate / TARGET_SAMPLE_RATE);
    this.debug(`Decimation factor: ${decimationFactor}`);

    this.workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
      const float32 = event.data;
      this.processFrame(float32, decimationFactor);
    };

    this.sourceNode.connect(this.workletNode);
    // Connect to destination to keep the graph alive (output is silent — worklet doesn't produce output)
    this.workletNode.connect(this.audioContext.destination);

    this.initialized = true;
    this.debug("Initialized, ring buffer filling");
  }

  private processFrame(float32: Float32Array, decimationFactor: number) {
    // Downsample and convert Float32 → Int16, write to ring buffer
    const downsampled: number[] = [];
    for (let i = 0; i < float32.length; i += decimationFactor) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      const int16 = s < 0 ? s * 0x8000 : s * 0x7fff;
      const sample = Math.round(int16);
      // Write to ring buffer
      this.ringBuffer[this.writePos % RING_BUFFER_SIZE] = sample;
      this.writePos++;
      this.samplesWritten++;

      if (this.streamingCallback) {
        downsampled.push(sample);
      }
    }

    // If streaming, send the downsampled chunk immediately
    if (this.streamingCallback && downsampled.length > 0) {
      const int16Array = new Int16Array(downsampled);
      this.streamingCallback(int16Array.buffer);
    }
  }

  /**
   * Start streaming audio. First flushes the ring buffer (pre-recorded audio),
   * then forwards live frames via the callback.
   */
  startStreaming(callback: AudioCallback) {
    this.debug("startStreaming()");

    // Flush ring buffer — the pre-recorded audio before the hotkey press
    const availableSamples = Math.min(
      this.samplesWritten,
      RING_BUFFER_SIZE
    );

    if (availableSamples > 0) {
      this.debug(`Flushing ${availableSamples} samples from ring buffer (~${(availableSamples / TARGET_SAMPLE_RATE).toFixed(2)}s)`);
      const buf = new Int16Array(availableSamples);

      if (this.samplesWritten <= RING_BUFFER_SIZE) {
        // Haven't wrapped yet — copy from start
        buf.set(this.ringBuffer.subarray(0, availableSamples));
      } else {
        // Ring buffer has wrapped — copy from writePos to end, then start to writePos
        const startIdx = this.writePos % RING_BUFFER_SIZE;
        const tailLen = RING_BUFFER_SIZE - startIdx;
        buf.set(this.ringBuffer.subarray(startIdx, startIdx + tailLen), 0);
        buf.set(this.ringBuffer.subarray(0, startIdx), tailLen);
      }

      callback(buf.buffer);
    }

    // Now forward live frames
    this.streamingCallback = callback;
  }

  /**
   * Stop streaming audio. The ring buffer continues filling in the background.
   */
  stopStreaming() {
    this.debug("stopStreaming()");
    this.streamingCallback = null;
  }

  /**
   * Fully dispose: stop mic, close AudioContext, reset state.
   */
  dispose() {
    this.debug("dispose()");
    this.streamingCallback = null;

    if (this.workletNode) {
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.audioContext) {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }

    this.ringBuffer = new Int16Array(RING_BUFFER_SIZE);
    this.writePos = 0;
    this.samplesWritten = 0;
    this.initialized = false;
    this.deviceKey = "";
    this.fallback = undefined;
  }

  get isInitialized(): boolean {
    return this.initialized;
  }
}

/** Singleton PCM capture instance */
export const pcmCapture = new PcmCapture();
