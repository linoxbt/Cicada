// Busy detection (SPEC §11 "Receiving", step 4): is someone else transmitting?
//
// The level is the RMS of each capture chunk inside the protocol's band (BAND_HZ), so room
// rumble, most speech energy and the other band do not count. "Loud" means above the noise
// floor by `ratio`; the floor is the quietest smoothed level of the last `floorWindowMs`, which
// is longer than any frame (a 140 B frame on AUDIBLE_NORMAL is 13.6 s) so a long transmission
// cannot become its own floor, yet a lasting change in room noise is learned within that time.
// `loudChunks` loud chunks in a row (3, as the spec says) make the channel busy; it turns idle
// after `hangoverMs` without a loud chunk, which bridges the 150 ms gaps inside a message. The
// spec's 1.5 s idle rule is applied by the link on top of this (ChannelWatch.quiet), for every
// transport alike.
//
// Loud chunks feed the floor too (audit A6, reviewed). Keeping them out stops a long signal from
// raising the floor, but a covered microphone or a moment of digital silence then sets a floor
// so low that ordinary room noise reads as loud and is never learned: the side stays "busy" and
// never replies (seen in the mic-cover test). With them in, the floor recovers within a window.
// The cost: more than `floorWindowMs` of unbroken loudness raises the floor. Frames are at most
// 13.6 s with quiet gaps, so that happens only where the gaps ring, in an echoey room, where the
// documented setting is ultrasound (docs/GATE_C.md).

import { BAND_HZ, type Band } from "./protocols";

/** A biquad section with its state, so filtering continues seamlessly across chunks. */
class Biquad {
  private z1 = 0;
  private z2 = 0;
  constructor(
    private readonly b0: number,
    private readonly b1: number,
    private readonly b2: number,
    private readonly a1: number,
    private readonly a2: number,
  ) {}

  /** RBJ cookbook second-order Butterworth section. */
  static butter(kind: "lowpass" | "highpass", fs: number, f0: number): Biquad {
    const w = (2 * Math.PI * Math.min(f0, fs * 0.45)) / fs;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / (2 * Math.SQRT1_2);
    const a0 = 1 + alpha;
    const [b0, b1, b2] = kind === "lowpass" ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2] : [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
    return new Biquad(b0 / a0, b1 / a0, b2 / a0, (-2 * cos) / a0, (1 - alpha) / a0);
  }

  step(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

/** RMS of a signal inside one band, chunk after chunk (filter state carries over). */
export class BandLevel {
  private readonly sections: Biquad[];

  constructor(sampleRate: number, band: Band) {
    const [lo, hi] = BAND_HZ[band];
    this.sections = [Biquad.butter("highpass", sampleRate, lo), Biquad.butter("highpass", sampleRate, lo), Biquad.butter("lowpass", sampleRate, hi), Biquad.butter("lowpass", sampleRate, hi)];
  }

  level(samples: Float32Array): number {
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
      let y = samples[i]!;
      for (const s of this.sections) y = s.step(y);
      sum += y * y;
    }
    return samples.length ? Math.sqrt(sum / samples.length) : 0;
  }
}

export interface BusyOptions {
  /** Loud chunks in a row before the channel counts as busy (SPEC: 3). */
  loudChunks: number;
  /** Quiet time after the last loud chunk before the channel counts as idle. */
  hangoverMs: number;
  /** How far above the noise floor counts as loud (amplitude ratio; 3.2 ≈ 10 dB). */
  ratio: number;
  /** The noise floor is the quietest smoothed level over this window. */
  floorWindowMs: number;
  /** Smoothing of the level before it is compared with the floor window. */
  smoothMs: number;
  /** Levels below this never count as loud (digital silence, a muted input). */
  minLevel: number;
}

export const DEFAULT_BUSY: BusyOptions = {
  loudChunks: 3,
  hangoverMs: 250,
  ratio: 3.2,
  floorWindowMs: 15_000,
  smoothMs: 60,
  minLevel: 1e-6,
};

export class BusyDetector {
  readonly opts: BusyOptions;
  private busy = false;
  private loudRun = 0;
  private sinceLoudMs = Number.POSITIVE_INFINITY;
  private smooth = -1;
  private readonly window: number[] = [];
  private windowLen = 0;

  constructor(
    /** Duration of one chunk. */
    private readonly chunkMs: number,
    opts: Partial<BusyOptions> = {},
  ) {
    this.opts = { ...DEFAULT_BUSY, ...opts };
    this.windowLen = Math.max(1, Math.round(this.opts.floorWindowMs / chunkMs));
  }

  get isBusy(): boolean {
    return this.busy;
  }

  /** The current noise floor estimate (0 until the first chunk). */
  get floor(): number {
    return this.window.length ? Math.min(...this.window) : 0;
  }

  /** The level that counts as loud right now. */
  get threshold(): number {
    return Math.max(this.opts.minLevel, this.floor * this.opts.ratio);
  }

  /**
   * One chunk's band level. `suppressed`: this device is playing (or its echo is still
   * ringing), so nothing can be learned about the others; the chunk is ignored entirely.
   */
  push(level: number, suppressed = false): boolean {
    if (suppressed) {
      this.busy = false;
      this.loudRun = 0;
      this.sinceLoudMs = Number.POSITIVE_INFINITY;
      return false;
    }
    const loud = this.window.length > 0 && level > this.threshold;
    // Floor tracking on a lightly smoothed level, so one quiet chunk inside a tone cannot drag
    // the floor down to nothing.
    const a = Math.min(1, this.chunkMs / Math.max(this.chunkMs, this.opts.smoothMs));
    this.smooth = this.smooth < 0 ? level : this.smooth + a * (level - this.smooth);
    this.window.push(this.smooth);
    if (this.window.length > this.windowLen) this.window.shift();

    if (loud) {
      this.loudRun++;
      this.sinceLoudMs = 0;
      if (this.loudRun >= this.opts.loudChunks) this.busy = true;
    } else {
      this.loudRun = 0;
      this.sinceLoudMs += this.chunkMs;
      if (this.busy && this.sinceLoudMs >= this.opts.hangoverMs) this.busy = false;
    }
    return this.busy;
  }
}
