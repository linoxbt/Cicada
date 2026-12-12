// Capture AudioWorklet (SPEC §11 "Receiving", step 2), used by the audio transport and the spike.
// Collects 128-sample render blocks from channel 0 into chunks of `chunk` samples and posts
// each chunk (transferred, not copied) with its RMS level to the main thread, which feeds
// ggwave. The chunk size comes from the modem: samplesPerFrame × rate / 48 kHz.

class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const chunk = options?.processorOptions?.chunk;
    if (!Number.isInteger(chunk) || chunk <= 0) throw new Error(`invalid chunk size: ${chunk}`);
    this.chunk = chunk;
    this.buf = new Float32Array(chunk);
    this.fill = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true; // no input connected yet
    let offset = 0;
    while (offset < channel.length) {
      const n = Math.min(channel.length - offset, this.chunk - this.fill);
      this.buf.set(channel.subarray(offset, offset + n), this.fill);
      this.fill += n;
      offset += n;
      if (this.fill === this.chunk) {
        let sum = 0;
        for (let i = 0; i < this.chunk; i++) sum += this.buf[i] * this.buf[i];
        const samples = this.buf;
        this.port.postMessage({ samples, rms: Math.sqrt(sum / this.chunk) }, [samples.buffer]);
        this.buf = new Float32Array(this.chunk);
        this.fill = 0;
      }
    }
    return true;
  }
}

registerProcessor("cicada-capture", CaptureProcessor);
