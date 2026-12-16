// The audio transport (SPEC §11): frames go out through the speaker as ggwave transmissions,
// one frame each, and come in through the microphone. It knows nothing about Web Audio: an
// AudioIO plays and captures samples. The browser's is WebAudioIO (webaudio.ts); the simulated
// room of scripts/audio-sim provides another, so Gate C runs this exact code in Node.
//
// Busy (onBusyChange) follows the loopback transport's meaning: true while this side plays,
// and while the microphone hears someone else in the protocol's band. This side's own sound,
// and its echo for `selfTailMs` after, is never mistaken for someone else.

import { type Clock, Listeners, type Transport, realClock } from "@cicada/transport";
import type { GgwaveModule } from "ggwave";
import { BandLevel, BusyDetector, type BusyOptions } from "./busy";
import type { AudioConfig } from "./config";
import { type Modem, createModem, loadGgwave } from "./modem";
import { bandOf } from "./protocols";

/** Speaker and microphone, as samples. */
export interface AudioIO {
  /** The capture and playback rate (an AudioContext's sampleRate; Android may not give 48 kHz). */
  readonly sampleRate: number;
  /** Starts capture; `onChunk` gets chunks of exactly `chunk` samples, in order. */
  start(chunk: number, onChunk: (samples: Float32Array) => void): Promise<void>;
  /** Plays samples; resolves when the last one has played. */
  play(samples: Float32Array<ArrayBuffer>): Promise<void>;
  stop(): void;
  /** Delay between play() ending and the last sample leaving the speaker, if the device reports it. */
  readonly outputLatencyMs?: number;
}

export interface AudioTransportOptions {
  io: AudioIO;
  config: AudioConfig;
  clock?: Clock;
  /** A loaded ggwave module; loaded on start() when omitted. */
  ggwave?: GgwaveModule;
  /** How long this side's own echo can ring after it stops playing. */
  selfTailMs?: number;
  busy?: Partial<BusyOptions>;
}

export interface AudioLevel {
  /** RMS of the last chunk in the protocol's band. */
  level: number;
  /** The level that counts as someone transmitting. */
  threshold: number;
  busy: boolean;
}

export interface AudioStats {
  framesSent: number;
  framesHeard: number;
  /** Seconds of audio played. */
  playedS: number;
}

/**
 * RT60 of a lively room is about 0.8 s; the laptop's own sound at its microphone starts some
 * 20 dB above a frame from 1 m away, so it needs about 0.6 s to fall under the busy threshold.
 */
export const DEFAULT_SELF_TAIL_MS = 600;

export class AudioTransport implements Transport {
  readonly name = "audio";
  readonly mtu: number;
  readonly stats: AudioStats = { framesSent: 0, framesHeard: 0, playedS: 0 };
  private readonly frames = new Listeners<Uint8Array>();
  private readonly busyListeners = new Listeners<boolean>();
  private readonly levelListeners = new Listeners<AudioLevel>();
  private readonly clock: Clock;
  private modem: Modem | null = null;
  private band: BandLevel | null = null;
  private detector: BusyDetector | null = null;
  private chain: Promise<void> = Promise.resolve();
  private playing = false;
  private echoUntil = Number.NEGATIVE_INFINITY;
  private busy = false;
  private running = false;
  /** Bumped by every begin() and stop(), so a start that outlives a stop can tell. */
  private generation = 0;
  private starting: Promise<void> | null = null;

  constructor(private readonly opts: AudioTransportOptions) {
    this.mtu = opts.config.frameMax;
    this.clock = opts.clock ?? realClock;
  }

  get config(): AudioConfig {
    return this.opts.config;
  }

  get sampleRate(): number {
    return this.opts.io.sampleRate;
  }

  /** Starts the microphone. In a browser, call it from a user gesture. */
  start(): Promise<void> {
    this.starting ??= this.begin().catch((err: unknown) => {
      this.starting = null;
      throw err;
    });
    return this.starting;
  }

  private async begin(): Promise<void> {
    const { io, config } = this.opts;
    // stop() during a start bumps the generation: the start must not come back to life after it.
    const generation = ++this.generation;
    const gg = this.opts.ggwave ?? (await loadGgwave());
    if (generation !== this.generation) throw new Error("audio transport stopped while starting");
    // One decoder, in the deployment's DSS mode, listening to the one protocol (A11, A12).
    const modem = createModem(gg, { sampleRate: io.sampleRate, dss: config.dss, rxProtocols: [config.protocol] });
    this.modem = modem;
    this.band = new BandLevel(io.sampleRate, bandOf(config.protocol));
    this.detector = new BusyDetector((modem.captureChunk / io.sampleRate) * 1000, this.opts.busy);
    this.running = true;
    try {
      await io.start(modem.captureChunk, (samples) => this.onChunk(samples));
    } catch (err) {
      if (generation === this.generation) this.running = false;
      this.release(modem);
      throw err;
    }
    if (generation !== this.generation) {
      // Stopped while the microphone was opening: stop() ran before there was a stream to close.
      io.stop();
      this.release(modem);
      throw new Error("audio transport stopped while starting");
    }
  }

  /** Disposes a modem once: stop() may already have disposed it. */
  private release(modem: Modem): void {
    if (this.modem !== modem) return;
    this.modem = null;
    modem.dispose();
  }

  send(frame: Uint8Array): Promise<void> {
    if (frame.length > this.mtu) return Promise.reject(new Error(`frame of ${frame.length} bytes exceeds mtu ${this.mtu}`));
    if (!this.running || !this.modem) return Promise.reject(new Error("audio transport not started"));
    const modem = this.modem;
    const { protocol, volume } = this.opts.config;
    // Encode now, while the bytes are known; play in order, one transmission at a time.
    let wave: Float32Array<ArrayBuffer>;
    try {
      wave = modem.encode(frame, protocol, volume);
    } catch (err) {
      return Promise.reject(err); // e.g. an empty frame: a rejected promise, never a throw (audit A6)
    }
    const p = this.chain.then(() => this.play(wave));
    this.chain = p.catch(() => {});
    return p;
  }

  private async play(wave: Float32Array<ArrayBuffer>): Promise<void> {
    if (!this.running) throw new Error("audio transport stopped");
    this.playing = true;
    this.updateBusy(false);
    try {
      await this.opts.io.play(wave);
      this.stats.framesSent++;
      this.stats.playedS += wave.length / this.opts.io.sampleRate;
    } finally {
      this.playing = false;
      // The echo keeps ringing for the tail, and the device's output buffer adds its own delay.
      this.echoUntil = this.clock.now() + (this.opts.selfTailMs ?? DEFAULT_SELF_TAIL_MS) + (this.opts.io.outputLatencyMs ?? 0);
      this.updateBusy(false);
    }
  }

  private onChunk(samples: Float32Array): void {
    const modem = this.modem;
    if (!this.running || !modem || !this.band || !this.detector) return;
    // Decode everything, own echo included: the link drops frames with its own `dir`, exactly
    // as it does on the loopback transport.
    const out = modem.decode(samples);
    if (out) {
      this.stats.framesHeard++;
      this.frames.emit(out);
    }
    const level = this.band.level(samples);
    const suppressed = this.playing || this.clock.now() < this.echoUntil;
    const remote = this.detector.push(level, suppressed);
    this.updateBusy(remote);
    this.levelListeners.emit({ level, threshold: this.detector.threshold, busy: this.busy });
  }

  private updateBusy(remote: boolean): void {
    const busy = this.playing || remote;
    if (busy === this.busy) return;
    this.busy = busy;
    this.busyListeners.emit(busy);
  }

  onFrame(cb: (frame: Uint8Array) => void): () => void {
    return this.frames.add(cb);
  }

  onBusyChange(cb: (busy: boolean) => void): () => void {
    return this.busyListeners.add(cb);
  }

  /** Every chunk's band level and the busy threshold: the phone's live mic dot. */
  onLevel(cb: (l: AudioLevel) => void): () => void {
    return this.levelListeners.add(cb);
  }

  stop(): void {
    this.generation++;
    this.running = false;
    this.starting = null;
    this.opts.io.stop();
    this.modem?.dispose();
    this.modem = null;
    if (this.busy) {
      this.busy = false;
      this.busyListeners.emit(false);
    }
  }
}
