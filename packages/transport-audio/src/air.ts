// A shared, simulated air for AudioTransports on a VirtualClock (or any Clock). Each device
// gets an AudioIO: what it plays reaches every device, its own microphone included, through a
// `path` the caller chooses; each microphone captures the sum of everything that reached it,
// plus its own background `noise`, in chunks timed by the clock.
//
// The package's own tests use a perfect wire (the identity path, faint noise). The Gate C
// simulation (scripts/audio-sim) gives it a room: speaker and microphone responses, distance,
// reverberation, noise and clock mismatch. Either way, AudioTransport runs unchanged on it.

import type { Clock, TimerHandle } from "@cicada/transport";
import type { AudioIO } from "./audio-transport";

export interface AirDevice {
  readonly id: string;
  readonly sampleRate: number;
}

/**
 * What `to`'s microphone receives when `from` plays `wave` (samples at from.sampleRate,
 * digital scale). The result is at to.sampleRate, starting when `from` starts playing:
 * leading silence models the time sound takes to travel.
 */
export type AirPath = (from: AirDevice, to: AirDevice, wave: Float32Array) => Float32Array;

/** `n` samples of `to`'s background, at to.sampleRate, continuing from the last call. */
export type AirNoise = (to: AirDevice, n: number) => Float32Array;

export interface SharedAirOptions {
  clock: Clock;
  path?: AirPath;
  noise?: AirNoise;
}

/** The identity path: every device hears every other one, and itself, exactly as played. */
export const WIRE_PATH: AirPath = (from, to, wave) => {
  if (from.sampleRate !== to.sampleRate) throw new Error("the wire path needs devices at one sample rate");
  return wave;
};

/** Faint white noise (RMS about 1e-4), seeded per device, so level floors are not zero. */
export function faintNoise(seed = 1): AirNoise {
  const state = new Map<string, number>();
  return (to, n) => {
    let s = state.get(to.id) ?? (seed * 2654435761 + to.id.length) >>> 0;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      out[i] = ((s / 2 ** 32) * 2 - 1) * 1.7e-4;
    }
    state.set(to.id, s);
    return out;
  };
}

interface Segment {
  /** Index of its first sample on the listener's timeline. */
  start: number;
  data: Float32Array;
}

interface Listener {
  device: AirDevice;
  segments: Segment[];
  /** Index of the next sample to capture. */
  pos: number;
  chunk: number;
  onChunk: ((x: Float32Array) => void) | null;
  timer: TimerHandle | null;
  /** Clock time at which sample 0 was captured. */
  t0: number;
}

export interface AirTransmission {
  from: string;
  /** Clock time it started and ended, ms. */
  startMs: number;
  endMs: number;
}

export class SharedAir {
  readonly clock: Clock;
  readonly transmissions: AirTransmission[] = [];
  private readonly path: AirPath;
  private readonly noise: AirNoise;
  private readonly listeners = new Map<string, Listener>();

  constructor(opts: SharedAirOptions) {
    this.clock = opts.clock;
    this.path = opts.path ?? WIRE_PATH;
    this.noise = opts.noise ?? faintNoise();
  }

  /** A speaker and microphone in this air. */
  device(id: string, sampleRate = 48_000): AudioIO & AirDevice {
    if (this.listeners.has(id)) throw new Error(`device ${id} already exists`);
    const device: AirDevice = { id, sampleRate };
    const l: Listener = { device, segments: [], pos: 0, chunk: 0, onChunk: null, timer: null, t0: this.clock.now() };
    this.listeners.set(id, l);
    return {
      id,
      sampleRate,
      start: async (chunk, onChunk) => {
        l.chunk = chunk;
        l.onChunk = onChunk;
        l.t0 = this.clock.now();
        l.pos = 0;
        this.schedule(l);
      },
      play: (samples) => this.play(device, samples),
      stop: () => {
        l.onChunk = null;
        this.clock.clearTimeout(l.timer);
        l.timer = null;
      },
    };
  }

  private play(from: AirDevice, wave: Float32Array): Promise<void> {
    const startMs = this.clock.now();
    const durMs = (wave.length / from.sampleRate) * 1000;
    for (const l of this.listeners.values()) {
      if (!l.onChunk) continue; // a microphone that is off hears nothing
      const data = this.path(from, l.device, wave);
      const start = Math.max(l.pos, Math.round(((startMs - l.t0) / 1000) * l.device.sampleRate));
      l.segments.push({ start, data });
    }
    this.transmissions.push({ from: from.id, startMs, endMs: startMs + durMs });
    return new Promise((resolve) => this.clock.setTimeout(resolve, durMs));
  }

  private schedule(l: Listener): void {
    // Chunk k holds samples [k·chunk, (k+1)·chunk) and is ready once its last sample is in.
    const nextEnd = l.pos + l.chunk;
    const due = l.t0 + (nextEnd / l.device.sampleRate) * 1000;
    l.timer = this.clock.setTimeout(() => this.capture(l), Math.max(0, due - this.clock.now()));
  }

  private capture(l: Listener): void {
    const cb = l.onChunk;
    if (!cb) return;
    const { pos, chunk } = l;
    const out = this.noise(l.device, chunk);
    const end = pos + chunk;
    for (const s of l.segments) {
      const a = Math.max(pos, s.start);
      const b = Math.min(end, s.start + s.data.length);
      for (let i = a; i < b; i++) out[i - pos] = (out[i - pos] as number) + (s.data[i - s.start] as number);
    }
    l.segments = l.segments.filter((s) => s.start + s.data.length > end);
    l.pos = end;
    this.schedule(l);
    cb(out);
  }
}
