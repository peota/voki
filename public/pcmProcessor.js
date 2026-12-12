/**
 * AudioWorklet processor that captures Float32 audio frames
 * and posts them to the main thread.
 */
class PcmProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      // Copy the Float32 channel data and send to main thread
      this.port.postMessage(new Float32Array(input[0]));
    }
    return true; // Keep processor alive
  }
}

registerProcessor("pcm-processor", PcmProcessor);
