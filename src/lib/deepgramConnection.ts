import { log } from "./logger";
import { connectionKey } from "./vocabulary";
import type { DeepgramPlan } from "./languages";

/** Who sees the words while they are being spoken (overlay live preview); null = nobody. */
export const liveTranscript: { listener: ((text: string) => void) | null } = { listener: null };

export interface SessionCallbacks {
  onPartialTranscript: (text: string) => void;
  onFinalTranscript: (text: string) => void;
  onError: (error: string) => void;
}

export type AudioEncoding = "webm-opus" | "linear16";

/**
 * Manages Deepgram WebSocket connections with proactive pre-warming.
 *
 * Strategy: one fresh WebSocket per recording session.
 * - On mount, pre-warms a connection (kept alive with KeepAlive pings).
 * - After each recording, closes the WS (CloseStream) and immediately opens
 *   a new one in the background for the next recording.
 * - ensureConnected() returns immediately if a warm connection exists,
 *   or waits for an in-progress connection to complete.
 */
class DeepgramConnectionManager {
  private ws: WebSocket | null = null;
  private apiKey = "";
  private language = "";
  /** `language_hint`s, with language "multi". */
  private hints: string[] = [];
  private encoding: AudioEncoding = "webm-opus";
  /** Personal vocabulary, sent as keyterm parameters. */
  private keyterms: string[] = [];
  /**
   * Deepgram refused a connection with these keyterms and accepted one without
   * (e.g. a language keyterm prompting doesn't support): stop sending them until
   * the config changes.
   */
  private keytermsRejected = false;
  private pendingChunks: ArrayBuffer[] = [];
  // In-flight connect promise so ensureConnected can await it
  private connectPromise: Promise<void> | null = null;
  // KeepAlive timer to keep idle connections alive
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;

  // Per-session state
  private sessionCallbacks: SessionCallbacks | null = null;
  private accumulatedFinal = "";
  /** Words per language in this session's finals (language=multi reports them). */
  private languageCounts = new Map<string, number>();
  private chunksSent = 0;
  private messagesReceived = 0;
  private inSession = false;
  private sessionStartTime = 0;

  private debug(msg: string) {
    log.debug("DeepgramConn", msg);
  }

  private elapsed(): string {
    if (!this.sessionStartTime) return "";
    return ` (+${Date.now() - this.sessionStartTime}ms)`;
  }

  /**
   * Ensure we have a connected WebSocket ready to use.
   * Returns instantly if a warm connection exists.
   * Waits for an in-progress connection if one is being established.
   * Opens a new connection if nothing is available.
   */
  async ensureConnected(
    apiKey: string,
    plan: DeepgramPlan,
    encoding: AudioEncoding = "webm-opus",
    keyterms: string[] = []
  ): Promise<void> {
    if (!apiKey) {
      throw new Error("Deepgram API key is not configured");
    }

    // A vocabulary change counts too: keyterms are fixed when the socket opens
    const language = plan.language;
    const hints = plan.hints;
    const configChanged =
      connectionKey({ apiKey, language, encoding, keyterms, hints }) !==
      connectionKey({ apiKey: this.apiKey, language: this.language, encoding: this.encoding, keyterms: this.keyterms, hints: this.hints });

    this.apiKey = apiKey;
    this.language = language;
    this.hints = hints;
    this.encoding = encoding;
    this.keyterms = keyterms;
    if (configChanged) this.keytermsRejected = false;

    // Already have a warm connection with matching config
    if (
      !configChanged &&
      this.ws?.readyState === WebSocket.OPEN &&
      !this.inSession
    ) {
      this.debug("Warm connection available, reusing");
      return;
    }

    // A connection attempt is in progress — wait for it (unless config changed)
    if (this.connectPromise && !configChanged) {
      this.debug("Connection in progress, waiting...");
      await this.connectPromise;
      return;
    }

    // Need a fresh connection — close anything stale first
    this.closeQuietly();
    await this.openConnection();
  }

  private openConnection(withKeyterms = !this.keytermsRejected): Promise<void> {
    const t0 = Date.now();
    const sendKeyterms = withKeyterms && this.keyterms.length > 0;
    let opened = false;

    this.connectPromise = new Promise<void>((resolve, reject) => {
      const params = new URLSearchParams({
        model: "nova-3",
        language: this.language,
        smart_format: "true",
        interim_results: "true",
        utterance_end_ms: "1000",
        vad_events: "true",
      });

      if (this.encoding === "linear16") {
        params.set("encoding", "linear16");
        params.set("sample_rate", "16000");
        params.set("channels", "1");
      }
      if (this.language === "multi") {
        // Code-switching: hints bias detection toward my languages (they don't restrict it)
        for (const hint of this.hints) params.append("language_hint", hint);
        params.set("endpointing", "100");
      }
      if (sendKeyterms) {
        for (const term of this.keyterms) params.append("keyterm", term);
      }

      const url = `wss://api.deepgram.com/v1/listen?${params.toString()}`;
      this.debug("Opening connection...");
      const ws = new WebSocket(url, ["token", this.apiKey]);
      this.ws = ws;

      this.ws.onopen = () => {
        opened = true;
        this.debug(`Connected! (${Date.now() - t0}ms)`);
        this.connectPromise = null;
        this.startKeepAlive();

        // Flush any audio chunks that arrived while connecting
        if (this.pendingChunks.length > 0) {
          this.debug(`Flushing ${this.pendingChunks.length} buffered chunks`);
          for (const chunk of this.pendingChunks) {
            this.ws!.send(chunk);
          }
          this.chunksSent += this.pendingChunks.length;
          this.pendingChunks = [];
        }

        resolve();
      };

      this.ws.onmessage = (event) => {
        this.handleMessage(event);
      };

      this.ws.onerror = () => {
        this.debug(`Connection error (${Date.now() - t0}ms)`);
        this.connectPromise = null;
        this.stopKeepAlive();
        if (!opened && sendKeyterms) {
          // Maybe the keyterms were refused: try once without them, and keep
          // them off only if that works
          log.warn("DeepgramConn", "Connection with vocabulary failed, retrying without it");
          const retry = this.openConnection(false);
          retry.then(() => {
            this.keytermsRejected = true;
          }, () => {});
          retry.then(resolve, (err) => {
            reject(err);
            this.sessionCallbacks?.onError("WebSocket connection error");
          });
          return;
        }
        reject(new Error("WebSocket connection error"));
        this.sessionCallbacks?.onError("WebSocket connection error");
      };

      this.ws.onclose = (e) => {
        this.debug(
          `Connection closed: code=${e.code} reason=${e.reason || "(none)"}`
        );
        // A socket that was already replaced (the retry without keyterms) owns nothing
        if (this.ws !== ws) return;
        this.connectPromise = null;
        this.stopKeepAlive();
        if (this.inSession) {
          this.debug("UNEXPECTED close during active session!");
        }
      };
    });

    return this.connectPromise;
  }

  private startKeepAlive() {
    this.stopKeepAlive();
    // Deepgram closes idle connections after ~12s. Ping every 8s to keep alive.
    this.keepAliveTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN && !this.inSession) {
        this.ws.send(JSON.stringify({ type: "KeepAlive" }));
      }
    }, 8000);
  }

  private stopKeepAlive() {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  private handleMessage(event: MessageEvent) {
    if (!this.inSession) return;

    this.messagesReceived++;
    try {
      const data = JSON.parse(event.data);

      if (this.messagesReceived <= 5) {
        this.debug(
          `msg #${this.messagesReceived}: type=${data.type}${this.elapsed()}`
        );
      }

      if (data.type === "Results") {
        const transcript =
          data.channel?.alternatives?.[0]?.transcript || "";
        if (!transcript) return;

        if (data.is_final) {
          countLanguages(data, this.languageCounts);
          this.accumulatedFinal +=
            (this.accumulatedFinal ? " " : "") + transcript;
          this.debug(`Final${this.elapsed()}: "${this.accumulatedFinal}"`);
          this.sessionCallbacks?.onFinalTranscript(this.accumulatedFinal);
        } else {
          const display = this.accumulatedFinal
            ? this.accumulatedFinal + " " + transcript
            : transcript;
          this.sessionCallbacks?.onPartialTranscript(display);
        }
      }
    } catch {
      // Ignore non-JSON messages
    }
  }

  /**
   * Start a new recording session on the current connection.
   */
  startSession(callbacks: SessionCallbacks) {
    this.stopKeepAlive(); // No KeepAlive during active recording
    this.sessionCallbacks = callbacks;
    this.languageCounts = new Map();
    this.accumulatedFinal = "";
    this.chunksSent = 0;
    this.messagesReceived = 0;
    this.inSession = true;
    this.sessionStartTime = Date.now();
    this.debug("Session started");
  }

  /**
   * Send audio data. Buffers if WS is still connecting.
   */
  sendAudio(data: ArrayBuffer) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.chunksSent++;
      if (this.chunksSent <= 3 || this.chunksSent % 20 === 0) {
        this.debug(
          `sendAudio #${this.chunksSent} size=${data.byteLength}${this.elapsed()}`
        );
      }
      this.ws.send(data);
    } else if (this.ws?.readyState === WebSocket.CONNECTING) {
      this.pendingChunks.push(data);
      if (this.pendingChunks.length <= 3) {
        this.debug(
          `Buffering chunk #${this.pendingChunks.length} (WS connecting)`
        );
      }
    } else {
      this.debug(
        `sendAudio DROPPED — WS state=${this.ws?.readyState ?? "null"}`
      );
    }
  }

  /**
   * Abandon the current recording session: no CloseStream, no waiting for
   * finals. The connection is replaced for the next recording.
   */
  cancelSession() {
    if (!this.inSession) return;
    this.debug("cancelSession()");
    this.inSession = false;
    this.sessionCallbacks = null;
    this.closeQuietly();
    this.resetSession();
    this.preWarmNext();
  }

  /**
   * End the current recording session.
   * Sends CloseStream, waits for final results, closes the WS,
   * then proactively opens a new connection for the next recording.
   */
  endSession(): Promise<{ text: string; language: string | null }> {
    return new Promise((resolve) => {
      this.inSession = false;
      const elapsed = this.elapsed();
      this.debug(
        `endSession()${elapsed} chunks=${this.chunksSent} msgs=${this.messagesReceived} text="${this.accumulatedFinal}"`
      );

      // Detach this session's socket and text: a dictation started while it
      // winds down gets a fresh connection and a clean session
      const ws = this.ws;
      let text = this.accumulatedFinal;
      const counts = new Map(this.languageCounts);
      const done = () => resolve({ text, language: dominantLanguage(counts) });
      this.ws = null;
      this.stopKeepAlive();
      this.resetSession();
      // Its errors no longer concern the connection manager
      if (ws) ws.onerror = null;
      const prepareNext = () => {
        if (!this.ws && !this.connectPromise) this.preWarmNext();
      };

      if (!ws || ws.readyState !== WebSocket.OPEN) {
        if (ws) {
          ws.onclose = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.close();
        }
        prepareNext();
        done();
        return;
      }

      // Listen for any remaining finals before the WS closes
      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === "Results") {
            const transcript =
              data.channel?.alternatives?.[0]?.transcript || "";
            if (transcript && data.is_final) {
              countLanguages(data, counts);
              text += (text ? " " : "") + transcript;
              this.debug("Late final: " + text);
            }
          }
        } catch {
          // ignore
        }
      };

      // When Deepgram closes the connection after CloseStream, resolve
      ws.onclose = () => {
        clearTimeout(timeout);
        this.debug(`endSession resolved (onclose): "${text}"`);
        prepareNext();
        done();
      };

      // Safety timeout — don't wait forever
      const timeout = setTimeout(() => {
        this.debug("endSession timeout — force closing");
        ws.onclose = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.close();
        prepareNext();
        done();
      }, 3000);

      this.debug("Sending CloseStream");
      ws.send(JSON.stringify({ type: "CloseStream" }));
    });
  }

  /**
   * Proactively open a new connection so the next recording starts instantly.
   */
  private preWarmNext() {
    this.debug("Pre-warming next connection...");
    // Try the vocabulary again: a refusal may have been a network blip
    this.openConnection(true).catch((err) => {
      this.debug("Pre-warm failed (will retry on next start): " + err);
    });
  }

  private resetSession() {
    this.sessionCallbacks = null;
    this.accumulatedFinal = "";
    this.languageCounts = new Map();
    this.chunksSent = 0;
    this.messagesReceived = 0;
    this.sessionStartTime = 0;
    this.pendingChunks = [];
  }

  /**
   * Silently close the current WS without triggering handlers.
   */
  private closeQuietly() {
    this.stopKeepAlive();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      if (
        this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING
      ) {
        this.ws.close();
      }
      this.ws = null;
    }
    this.connectPromise = null;
  }

  /**
   * Fully disconnect and clean up.
   */
  disconnect() {
    this.debug("disconnect()");
    this.closeQuietly();
    this.resetSession();
    this.inSession = false;
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }
}

/** Singleton connection manager */
export const deepgramConnection = new DeepgramConnectionManager();

/** Add a final result's per-word languages (language=multi) to `counts`. */
export function countLanguages(data: any, counts: Map<string, number>) {
  const alt = data?.channel?.alternatives?.[0];
  const words: any[] = Array.isArray(alt?.words) ? alt.words : [];
  let any = false;
  for (const w of words) {
    if (typeof w?.language === "string" && w.language) {
      const code = w.language.split("-")[0].toLowerCase();
      counts.set(code, (counts.get(code) ?? 0) + 1);
      any = true;
    }
  }
  // No per-word languages: the result's own list, weighted by its words
  if (!any && Array.isArray(alt?.languages) && typeof alt.languages[0] === "string") {
    const code = alt.languages[0].split("-")[0].toLowerCase();
    counts.set(code, (counts.get(code) ?? 0) + Math.max(1, words.length));
  }
}

/** The language with the most words, or null. */
export function dominantLanguage(counts: Map<string, number>): string | null {
  let best: string | null = null;
  let most = 0;
  for (const [code, n] of counts) {
    if (n > most) {
      best = code;
      most = n;
    }
  }
  return best;
}
