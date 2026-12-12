// The simulated air between the laptop and the phone: speaker response, a reverberant room,
// distance, background noise, microphone response and self-noise, and the two devices'
// clock mismatch. Levels are tracked in dB SPL so the assumptions can be read and argued with.
//
// What it cannot capture: the exact response of the owner's laptop and phone, nonlinear
// distortion at high volume, body or furniture shadowing, Chrome's audio stack and OS-level
// processing beyond what the spike disables. It complements the over-the-air test; it does
// not replace it.

import {
  applyBiquads, babbleNoise, butterworth, convolve, highShelf, pinkNoise, resample, rms, rng, setRms, whiteNoise,
  type Biquad, type Rng,
} from "./dsp";

export const SOURCE_RATE = 48_000;
const SPEED_OF_SOUND = 343;

/** Digital RMS at the phone for a sound of `spl` dB SPL: a typical MEMS microphone reads 94 dB SPL as −26 dBFS. */
export const splToRms = (spl: number) => 10 ** ((spl - 120) / 20);

// ---------------------------------------------------------------------------
// Room: shoebox image-source model

export interface Room {
  /** Width, depth, height in metres. */
  size: readonly [number, number, number];
  /** Reverberation time, seconds. Sets the wall reflection coefficient through Sabine's formula. */
  rt60: number;
}

/** A furnished living room or small office. RT60 0.5 s is typical for one (0.4–0.6 s). */
export const LIVING_ROOM: Room = { size: [5, 4, 2.7], rt60: 0.5 };
/** The same room with carpet, curtains and a sofa: a bedroom or a well-furnished lounge. */
export const DRY_ROOM: Room = { size: [5, 4, 2.7], rt60: 0.3 };
/** The same room with hard floors and bare walls: a kitchen, a hall, an empty office. */
export const LIVE_ROOM: Room = { size: [5, 4, 2.7], rt60: 0.8 };

export type Vec3 = readonly [number, number, number];

/**
 * Wall reflection coefficient β from RT60 by Sabine's formula (RT60 = 0.161 V / (S α),
 * β = √(1 − α)). Only a starting point: a shoebox image model decays more slowly than Sabine
 * predicts (0.71 s for a 0.5 s target, measured), so calibratedReflection() corrects it.
 */
export function reflectionCoefficient(room: Room): number {
  const [x, y, z] = room.size;
  const v = x * y * z;
  const s = 2 * (x * y + x * z + y * z);
  const alpha = Math.min(1, (0.161 * v) / (s * room.rt60));
  return Math.sqrt(1 - alpha);
}

/**
 * Room impulse response by the image-source method (Allen & Berkley 1979), every image up to
 * `lengthS` seconds, each placed with a windowed-sinc fractional delay. Gains are relative to
 * the direct sound at 1 m, so the direct path at distance d has gain 1/d.
 */
export function roomImpulseResponse(
  room: Room, source: Vec3, mic: Vec3, fs = SOURCE_RATE, lengthS = room.rt60 * 1.2, beta = reflectionCoefficient(room),
): Float64Array {
  const n = Math.ceil(lengthS * fs);
  const h = new Float64Array(n);
  const maxDist = lengthS * SPEED_OF_SOUND;
  const [lx, ly, lz] = room.size;
  const half = 8;
  const range = (l: number) => Math.ceil(maxDist / (2 * l)) + 1;
  const [rx, ry, rz] = [range(lx), range(ly), range(lz)];
  for (let nx = -rx; nx <= rx; nx++) {
    for (let ny = -ry; ny <= ry; ny++) {
      for (let nz = -rz; nz <= rz; nz++) {
        for (let px = 0; px <= 1; px++) {
          for (let py = 0; py <= 1; py++) {
            for (let pz = 0; pz <= 1; pz++) {
              const ix = (1 - 2 * px) * source[0] + 2 * nx * lx;
              const iy = (1 - 2 * py) * source[1] + 2 * ny * ly;
              const iz = (1 - 2 * pz) * source[2] + 2 * nz * lz;
              const d = Math.hypot(ix - mic[0], iy - mic[1], iz - mic[2]);
              if (d > maxDist) continue;
              const reflections = Math.abs(nx - px) + Math.abs(nx) + Math.abs(ny - py) + Math.abs(ny) + Math.abs(nz - pz) + Math.abs(nz);
              const gain = beta ** reflections / Math.max(d, 0.05);
              const t = (d / SPEED_OF_SOUND) * fs;
              const c = Math.floor(t);
              for (let k = c - half + 1; k <= c + half; k++) {
                if (k < 0 || k >= n) continue;
                const x = t - k;
                const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
                h[k] = (h[k] as number) + gain * sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / half));
              }
            }
          }
        }
      }
    }
  }
  return h;
}

/** RT60 of an impulse response by Schroeder backward integration, T20 (−5 to −25 dB) × 3. */
export function measureRt60(h: Float64Array, fs = SOURCE_RATE): number {
  const edc = new Float64Array(h.length);
  let acc = 0;
  for (let i = h.length - 1; i >= 0; i--) edc[i] = acc += (h[i] as number) ** 2;
  const total = edc[0] as number;
  const at = (db: number) => edc.findIndex((e) => 10 * Math.log10(e / total) <= db);
  const a = at(-5);
  const b = at(-25);
  if (a < 0 || b < 0) return Number.NaN;
  return ((b - a) / fs) * 3;
}

/**
 * The β whose image-model room actually measures `room.rt60`, by bisection. The impulse
 * response is computed over 1.6 × RT60 here so the −25 dB point is well inside it.
 */
export function calibratedReflection(room: Room, source: Vec3, mic: Vec3, fs = SOURCE_RATE): number {
  let lo = 0.3;
  let hi = 0.99;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    const rt = measureRt60(roomImpulseResponse(room, source, mic, fs, room.rt60 * 1.6, mid), fs);
    if (rt > room.rt60) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

// ---------------------------------------------------------------------------
// Devices

export interface DeviceProfile {
  name: string;
  /** Laptop speaker: band-pass and treble tilt. */
  speaker: { highpassHz: number; shelfHz: number; shelfDb: number; lowpassHz: number };
  /** Phone microphone. */
  mic: { highpassHz: number; lowpassHz: number; lowpassOrder: 2 | 4; selfNoiseSpl: number };
  /**
   * Signal level at 1 m from the laptop, dB SPL. ggwave at volume 25 is about 24 dB under
   * digital full scale (measured: RMS 0.06); a laptop at 80% plays a full-scale tone at
   * roughly 68–75 dB SPL at 1 m, so its signal is about 44–51 dB SPL.
   */
  signalSplAt1m: number;
  /** Sample-clock mismatch between the two devices, parts per million (typical crystals: ±20–50). */
  clockPpm: number;
}

export const TYPICAL_DEVICES: DeviceProfile = {
  name: "typical laptop and phone",
  speaker: { highpassHz: 250, shelfHz: 10_000, shelfDb: -6, lowpassHz: 18_000 },
  mic: { highpassHz: 100, lowpassHz: 20_000, lowpassOrder: 2, selfNoiseSpl: 29 },
  signalSplAt1m: 48,
  clockPpm: 40,
};

/** A small, quiet laptop speaker with little treble and a phone mic that rolls off early. */
export const WEAK_DEVICES: DeviceProfile = {
  name: "weak laptop speaker and phone mic",
  speaker: { highpassHz: 400, shelfHz: 8_000, shelfDb: -10, lowpassHz: 14_000 },
  mic: { highpassHz: 100, lowpassHz: 16_000, lowpassOrder: 4, selfNoiseSpl: 32 },
  signalSplAt1m: 42,
  clockPpm: 100,
};

export function speakerFilters(d: DeviceProfile, fs = SOURCE_RATE): Biquad[] {
  return [
    ...butterworth("highpass", fs, d.speaker.highpassHz, 2),
    highShelf(fs, d.speaker.shelfHz, d.speaker.shelfDb),
    ...butterworth("lowpass", fs, d.speaker.lowpassHz, 4),
  ];
}

export function micFilters(d: DeviceProfile, fs = SOURCE_RATE): Biquad[] {
  return [...butterworth("highpass", fs, d.mic.highpassHz, 2), ...butterworth("lowpass", fs, d.mic.lowpassHz, d.mic.lowpassOrder)];
}

// ---------------------------------------------------------------------------
// Scenario: one set of conditions the over-the-air procedure asks for

export type NoiseKind = "quiet" | "talk";

export interface Scenario {
  id: string;
  /** Labels as the spike page writes them, so the report reads simulated runs like real ones. */
  distance: string;
  room: string;
  distanceM: number;
  noise: NoiseKind;
  devices: DeviceProfile;
  captureRate: number;
  /** Defaults to LIVING_ROOM. */
  acoustics?: Room;
  /** Optional override of devices.signalSplAt1m, for level sweeps. */
  signalSplAt1m?: number;
}

/** Broadband background levels at the phone, dB SPL. */
export const NOISE_SPL: Record<NoiseKind, number> = {
  quiet: 35, // a quiet room: ventilation, distant traffic
  talk: 55, // people talking a few metres away
};

/** The laptop sits on a table; the phone lies on the same table, `distanceM` away. */
export function placement(room: Room, distanceM: number): { source: Vec3; mic: Vec3 } {
  const source: Vec3 = [1.2, 1.7, 0.8];
  const mic: Vec3 = [Math.min(room.size[0] - 0.3, source[0] + distanceM), source[1] + 0.15, 0.78];
  return { source, mic };
}

export interface ChannelResult {
  /** What the phone captures, at scenario.captureRate. */
  captured: Float32Array<ArrayBuffer>;
  /** Signal-to-noise ratio of the captured stream over the frames' band, dB (for the report). */
  snrDb: number;
}

/** Caches impulse responses by room geometry; they take a moment to build. */
const rirCache = new Map<string, Float32Array>();

export function rirFor(room: Room, distanceM: number): Float32Array {
  const key = `${room.size.join("x")}|${room.rt60}|${distanceM}`;
  let h = rirCache.get(key);
  if (!h) {
    const { source, mic } = placement(room, distanceM);
    const beta = calibratedReflection(room, source, mic);
    h = Float32Array.from(roomImpulseResponse(room, source, mic, SOURCE_RATE, room.rt60 * 1.2, beta));
    rirCache.set(key, h);
  }
  return h;
}

/**
 * Sends `transmitted` (ggwave output at 48 kHz, digital scale) through the channel.
 * `signalRms` is the digital RMS of the transmitted frames while sounding, which maps to
 * the scenario's signal level at 1 m.
 */
export function transmit(transmitted: Float32Array, signalRms: number, s: Scenario, seed: number): ChannelResult {
  const room = s.acoustics ?? LIVING_ROOM;
  const r: Rng = rng(seed);
  const level = s.signalSplAt1m ?? s.devices.signalSplAt1m;

  // 1. Speaker: band and tilt, then scale so the sounding signal is `level` dB SPL at 1 m.
  const air = Float32Array.from(transmitted);
  applyBiquads(air, speakerFilters(s.devices));
  const gain = splToRms(level) / signalRms;
  for (let i = 0; i < air.length; i++) air[i] = (air[i] as number) * gain;

  // 2. Room and distance: the impulse response carries 1/d spreading and the reflections.
  const atMic = convolve(air, rirFor(room, s.distanceM)).subarray(0, air.length + Math.round(0.2 * SOURCE_RATE));
  const signal = Float32Array.from(atMic);

  // 3. Background noise and the microphone's own hiss, both at the phone.
  const noise = s.noise === "quiet" ? pinkNoise(signal.length, r) : babbleNoise(signal.length, SOURCE_RATE, r);
  setRms(noise, splToRms(NOISE_SPL[s.noise]));
  const hiss = whiteNoise(signal.length, r);
  setRms(hiss, splToRms(s.devices.mic.selfNoiseSpl));

  const mixed = new Float32Array(signal.length);
  for (let i = 0; i < mixed.length; i++) mixed[i] = (signal[i] as number) + (noise[i] as number) + (hiss[i] as number);

  // 4. Microphone response.
  applyBiquads(mixed, micFilters(s.devices));

  // SNR in the frames' band, for the report: filter signal and noise alike and compare.
  const snrDb = bandSnr(signal, noise, hiss, s);

  // 5. The phone's clock: its sample rate, and its mismatch with the laptop's.
  const sign = r() < 0.5 ? -1 : 1;
  const ratio = (s.captureRate / SOURCE_RATE) * (1 + (sign * s.devices.clockPpm) / 1e6);
  const captured = resample(mixed, ratio);
  return { captured, snrDb };
}

function bandSnr(signal: Float32Array, noise: Float32Array, hiss: Float32Array, s: Scenario): number {
  // The audible frames sit at about 1.9–7.8 kHz, the ultrasound ones at 13.6–19.4 kHz (measured).
  // The band is chosen by where the signal's energy is.
  const lowBand = [...butterworth("highpass", SOURCE_RATE, 1800, 4), ...butterworth("lowpass", SOURCE_RATE, 8000, 4)];
  const highBand = [...butterworth("highpass", SOURCE_RATE, 13_000, 4), ...butterworth("lowpass", SOURCE_RATE, 20_000, 4)];
  const filtered = (x: Float32Array, f: Biquad[]) => {
    const y = Float32Array.from(x);
    applyBiquads(y, [...micFilters(s.devices), ...f]);
    return y;
  };
  const sigLow = rms(filtered(signal, lowBand));
  const sigHigh = rms(filtered(signal, highBand));
  const band = sigHigh > sigLow ? highBand : lowBand;
  const noiseAll = new Float32Array(noise.length);
  for (let i = 0; i < noise.length; i++) noiseAll[i] = (noise[i] as number) + (hiss[i] as number);
  return 20 * Math.log10(Math.max(sigLow, sigHigh) / rms(filtered(noiseAll, band)));
}
