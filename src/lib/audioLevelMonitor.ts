import { log } from "./logger";
import { openMic, SYSTEM_DEFAULT_MIC, type MicrophoneChoice } from "./mic";

const SPEECH_THRESHOLD = 0.015; // RMS threshold for speech detection
const HOLD_MS = 300; // Keep "speaking" for this long after last detection
const POLL_INTERVAL = 33; // ~30fps

// Live equalizer: the voice range split into log-spaced bands
const BAND_LOW_HZ = 100; // low enough to catch a deep voice's fundamental
const BAND_HIGH_HZ = 5000;
const TILT_DB_PER_OCTAVE = 3; // speech falls off with pitch; lift the high bands so they move too
const RANGE_DB = 40; // dynamic range shown, measured down from the running peak
const PEAK_FLOOR_DB = -62; // never auto-gain past this, or room noise fills the bars
const PEAK_DECAY_DB_PER_S = 8;
const GATE_LOW_RMS = 0.006; // below: bars rest
const GATE_HIGH_RMS = 0.018; // above: bars fully live

class AudioLevelMonitor {
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private intervalId: number | null = null;
  private callback: ((speaking: boolean) => void) | null = null;
  private lastSpeechTime = 0;
  private wasSpeaking = false;
  private initialized = false;
  private deviceKey = "";
  /** Bumped by every init and dispose, so an init that finishes after a dispose backs out. */
  private initGen = 0;
  // Equalizer state
  private freqData: Float32Array | null = null;
  private timeData: Float32Array | null = null;
  private bandBins: [number, number][] = [];
  private bandTilt: number[] = [];
  private peakDb = PEAK_FLOOR_DB;
  private lastBandsAt = 0;
  /** Loudest level (RMS) since the last start() or resetPeak(); null = not measured. */
  private peakRms: number | null = null;

  async init(choice: MicrophoneChoice = SYSTEM_DEFAULT_MIC): Promise<void> {
    const newDeviceKey = `${choice.id}|${choice.label}|${choice.webviewId}`;

    if (this.initialized && this.deviceKey === newDeviceKey && this.audioContext) {
      return;
    }

    if (this.initialized) {
      this.dispose();
    }

    this.deviceKey = newDeviceKey;
    const gen = ++this.initGen;
    log.debug("AudioLevelMonitor", `Initializing (device=${choice.label || "default"})`);

    // The meter only animates the pill; the fallback is reported by the engine's own capture
    const stream = (await openMic({ echoCancellation: true, noiseSuppression: true }, choice)).stream;
    if (gen !== this.initGen) {
      // Disposed (dictation cancelled) while the mic was opening: don't keep it
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    this.audioContext = new AudioContext();
    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = 2048; // ~23 Hz bins: fine enough to split the low voice bands
    this.analyser.smoothingTimeConstant = 0.55;
    this.source = this.audioContext.createMediaStreamSource(this.stream);
    this.source.connect(this.analyser);
    this.initialized = true;
    log.debug("AudioLevelMonitor", "Initialized");
  }

  start(callback: (speaking: boolean) => void): void {
    if (!this.initialized || !this.analyser) {
      log.warn("AudioLevelMonitor", "start() called before init()");
      return;
    }

    this.stop();
    this.callback = callback;
    this.lastSpeechTime = 0;
    this.wasSpeaking = false;
    this.peakDb = PEAK_FLOOR_DB;
    this.lastBandsAt = 0;
    this.peakRms = 0;

    const dataArray = new Float32Array(this.analyser.fftSize);

    this.intervalId = window.setInterval(() => {
      if (!this.analyser || !this.callback) return;

      this.analyser.getFloatTimeDomainData(dataArray);

      // Compute RMS energy
      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) {
        sum += dataArray[i] * dataArray[i];
      }
      const rms = Math.sqrt(sum / dataArray.length);
      this.peakRms = Math.max(this.peakRms ?? 0, rms);

      const now = Date.now();
      if (rms > SPEECH_THRESHOLD) {
        this.lastSpeechTime = now;
      }

      // Hysteresis: quick attack, 300ms hold after silence
      const isSpeaking =
        this.lastSpeechTime > 0 && now - this.lastSpeechTime < HOLD_MS;

      // Only update when state changes
      if (isSpeaking !== this.wasSpeaking) {
        this.wasSpeaking = isSpeaking;
        this.callback(isSpeaking);
      }
    }, POLL_INTERVAL);
  }

  /**
   * Fill `out` with one level per band, 0..1, lowest pitch first: the live
   * equalizer. Auto-gained against a decaying peak so quiet and loud mics both
   * fill the range, and gated by loudness so room noise reads as rest.
   * Returns false when there is no microphone to read.
   */
  readBands(out: Float32Array): boolean {
    const analyser = this.analyser;
    if (!this.initialized || !analyser || !this.audioContext) return false;

    if (this.bandBins.length !== out.length) this.layoutBands(out.length);
    if (!this.freqData) this.freqData = new Float32Array(analyser.frequencyBinCount);
    if (!this.timeData) this.timeData = new Float32Array(analyser.fftSize);
    analyser.getFloatFrequencyData(this.freqData);
    analyser.getFloatTimeDomainData(this.timeData);

    let sum = 0;
    for (let i = 0; i < this.timeData.length; i++) sum += this.timeData[i] * this.timeData[i];
    const rms = Math.sqrt(sum / this.timeData.length);
    const g = Math.min(1, Math.max(0, (rms - GATE_LOW_RMS) / (GATE_HIGH_RMS - GATE_LOW_RMS)));
    const gate = g * g * (3 - 2 * g);

    // Band energy in dB (mean power across the band's bins), tilt-compensated
    let loudest = -Infinity;
    for (let b = 0; b < out.length; b++) {
      const [from, to] = this.bandBins[b];
      let power = 0;
      for (let i = from; i < to; i++) power += 10 ** (this.freqData[i] / 10);
      const db = 10 * Math.log10(power / (to - from) + 1e-12) + this.bandTilt[b];
      out[b] = db;
      if (db > loudest) loudest = db;
    }

    const now = performance.now();
    const dt = this.lastBandsAt ? Math.min(0.25, (now - this.lastBandsAt) / 1000) : 0;
    this.lastBandsAt = now;
    this.peakDb = Math.max(loudest, this.peakDb - PEAK_DECAY_DB_PER_S * dt, PEAK_FLOOR_DB);

    const floor = this.peakDb - RANGE_DB;
    for (let b = 0; b < out.length; b++) {
      const level = Math.min(1, Math.max(0, (out[b] - floor) / RANGE_DB));
      out[b] = level * level * gate; // squared: dB is already compressed; this restores punch
    }
    return true;
  }

  private layoutBands(count: number): void {
    const sampleRate = this.audioContext!.sampleRate;
    const binHz = sampleRate / this.analyser!.fftSize;
    const ratio = (BAND_HIGH_HZ / BAND_LOW_HZ) ** (1 / count);
    this.bandBins = [];
    this.bandTilt = [];
    let lastTo = 0;
    for (let b = 0; b < count; b++) {
      const lo = BAND_LOW_HZ * ratio ** b;
      const hi = lo * ratio;
      const from = Math.max(lastTo, Math.round(lo / binHz));
      const to = Math.max(from + 1, Math.round(hi / binHz));
      this.bandBins.push([from, to]);
      this.bandTilt.push(TILT_DB_PER_OCTAVE * Math.log2(Math.sqrt(lo * hi) / BAND_LOW_HZ));
      lastTo = to;
    }
  }

  stop(): void {
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.wasSpeaking) {
      this.callback?.(false);
    }
    this.callback = null;
    this.wasSpeaking = false;
    this.lastSpeechTime = 0;
  }

  dispose(): void {
    this.initGen++;
    this.stop();
    this.source?.disconnect();
    this.analyser?.disconnect();
    this.audioContext?.close().catch(() => {});
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
    }
    this.audioContext = null;
    this.analyser = null;
    this.source = null;
    this.stream = null;
    this.initialized = false;
    this.deviceKey = "";
    this.freqData = null;
    this.timeData = null;
    this.bandBins = [];
    this.peakDb = PEAK_FLOOR_DB;
  }

  /** Forget the loudest level, e.g. when a dictation starts before the meter does. */
  resetPeak(): void {
    this.peakRms = null;
  }

  /**
   * Loudest level (RMS, 0..1) heard since the meter last started; kept after
   * stop(). Undefined when the meter didn't run (no mic for it).
   */
  get peak(): number | undefined {
    return this.peakRms === null ? undefined : Math.min(1, this.peakRms);
  }

  get isInitialized(): boolean {
    return this.initialized;
  }
}

/** Singleton audio level monitor for voice activity detection */
export const audioLevelMonitor = new AudioLevelMonitor();
