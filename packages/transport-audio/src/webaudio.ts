// The browser's speaker and microphone (SPEC §11 "Sending" and "Receiving"): an AudioContext,
// getUserMedia with all voice processing off, the capture AudioWorklet, and one
// AudioBufferSourceNode per transmission. Plus the screen wake lock for the phone.

import { DEFAULT_SELF_TAIL_MS, type AudioIO, AudioTransport, type AudioTransportOptions } from "./audio-transport";
import type { AudioConfig } from "./config";
import { CAPTURE_PROCESSOR, CAPTURE_WORKLET_URL } from "./worklet";

/** ggwave works at 48 kHz internally; other rates are resampled by ggwave itself (A11). */
export const REQUESTED_SAMPLE_RATE = 48_000;

/** Browser voice processing destroys the tones: all three flags off (SPEC §11, mandatory). */
export const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
};

const VOICE_PROCESSING = ["echoCancellation", "noiseSuppression", "autoGainControl"] as const;

/**
 * The voice-processing flags a browser left on despite MIC_CONSTRAINTS (SPEC §19: "decodes fail
 * on phone, work on laptop"). Browsers may ignore a constraint silently; the track's settings say
 * what actually runs. A flag the browser doesn't report is not counted.
 */
export function voiceProcessingLeftOn(settings: MediaTrackSettings): string[] {
  return VOICE_PROCESSING.filter((k) => settings[k] === true);
}

/** How long past a sound's own length play() waits for `ended` before giving up. */
export const PLAY_GUARD_MS = 2000;

export class WebAudioIO implements AudioIO {
  readonly ctx: AudioContext;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private sink: GainNode | null = null;
  private readonly playing = new Set<AudioBufferSourceNode>();
  /** The microphone's label and rate once capture runs, for the details sheet and logs. */
  device: { label: string; sampleRate: number | null; processing: string[] } | null = null;

  /** Create it inside a user gesture: browsers start an AudioContext only then. */
  constructor(ctx?: AudioContext) {
    this.ctx = ctx ?? new AudioContext({ sampleRate: REQUESTED_SAMPLE_RATE, latencyHint: "interactive" });
  }

  get sampleRate(): number {
    return this.ctx.sampleRate;
  }

  async start(chunk: number, onChunk: (samples: Float32Array) => void): Promise<void> {
    if (this.ctx.state === "suspended") await this.ctx.resume();
    await this.ctx.audioWorklet.addModule(CAPTURE_WORKLET_URL);
    const stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
    const source = this.ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(this.ctx, CAPTURE_PROCESSOR, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: "explicit",
      processorOptions: { chunk },
    });
    // A silent path to the destination keeps the graph pulling the worklet on every browser.
    const sink = this.ctx.createGain();
    sink.gain.value = 0;
    source.connect(node).connect(sink).connect(this.ctx.destination);
    node.port.onmessage = (e: MessageEvent<{ samples: Float32Array }>) => onChunk(e.data.samples);
    this.stream = stream;
    this.source = source;
    this.node = node;
    this.sink = sink;
    const track = stream.getAudioTracks()[0];
    const settings = track?.getSettings() ?? {};
    this.device = { label: track?.label || "microphone", sampleRate: settings.sampleRate ?? null, processing: voiceProcessingLeftOn(settings) };
  }

  /** Output delay the context reports (device buffers): this side's sound is still leaving after play() ends. */
  get outputLatencyMs(): number {
    const c = this.ctx as AudioContext & { outputLatency?: number };
    return ((c.outputLatency ?? 0) + (c.baseLatency ?? 0)) * 1000;
  }

  async play(samples: Float32Array<ArrayBuffer>): Promise<void> {
    // Android suspends a context in the background or on an audio interruption. A suspended
    // context never ends a source, so every later send would wait forever (audit A6).
    if (this.ctx.state === "suspended") await this.ctx.resume().catch(() => {});
    await new Promise<void>((resolve) => {
      const buffer = this.ctx.createBuffer(1, samples.length, this.ctx.sampleRate);
      buffer.copyToChannel(samples, 0);
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(this.ctx.destination);
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(guard);
        try {
          src.stop();
        } catch {
          /* never started or already stopped */
        }
        src.disconnect();
        this.playing.delete(src);
        resolve();
      };
      // If `ended` never comes (the context stalled), give up a little after the sound's length.
      const guard = setTimeout(finish, (samples.length / this.ctx.sampleRate) * 1000 + PLAY_GUARD_MS);
      src.onended = finish;
      this.playing.add(src);
      src.start();
    });
  }

  stop(): void {
    for (const src of this.playing) {
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
    }
    if (this.node) this.node.port.onmessage = null;
    this.node?.disconnect();
    this.source?.disconnect();
    this.sink?.disconnect();
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.node = null;
    this.source = null;
    this.sink = null;
    this.stream = null;
  }

  close(): Promise<void> {
    this.stop();
    return this.ctx.close();
  }
}

/** An AudioTransport on this browser's speaker and microphone. Call from a user gesture. */
export function createWebAudioTransport(config: AudioConfig, opts: Omit<AudioTransportOptions, "io" | "config"> = {}): { transport: AudioTransport; io: WebAudioIO } {
  const io = new WebAudioIO();
  return { io, transport: new AudioTransport({ io, config, selfTailMs: DEFAULT_SELF_TAIL_MS, ...opts }) };
}

/**
 * Keeps the screen on while listening (SPEC §11 "Phone specifics"). The browser drops the lock
 * when the page is hidden, so it is taken again whenever the page becomes visible.
 */
export class ScreenWakeLock {
  private sentinel: WakeLockSentinel | null = null;
  private wanted = false;

  get supported(): boolean {
    return typeof navigator !== "undefined" && "wakeLock" in navigator;
  }

  get held(): boolean {
    return this.sentinel !== null && !this.sentinel.released;
  }

  async acquire(): Promise<boolean> {
    this.wanted = true;
    document.addEventListener("visibilitychange", this.onVisible);
    return this.request();
  }

  release(): void {
    this.wanted = false;
    document.removeEventListener("visibilitychange", this.onVisible);
    void this.sentinel?.release().catch(() => {});
    this.sentinel = null;
  }

  private onVisible = (): void => {
    if (this.wanted && document.visibilityState === "visible" && !this.held) void this.request();
  };

  private async request(): Promise<boolean> {
    if (!this.supported) return false;
    try {
      this.sentinel = await navigator.wakeLock.request("screen");
      return true;
    } catch {
      return false; // refused (battery saver, not visible): listening still works
    }
  }
}
