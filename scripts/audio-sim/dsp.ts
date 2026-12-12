// Signal processing for the simulated acoustic channel: FFT convolution, biquad filters,
// band-limited resampling, coloured noise and a seeded PRNG. No dependencies, Float32 in and out.

// ---------------------------------------------------------------------------
// Seeded randomness, so every simulated run can be repeated exactly.

export type Rng = () => number;

/** mulberry32: small, fast, good enough for noise and jitter. Returns [0, 1). */
export function rng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal sample (Box–Muller). */
export function gaussian(r: Rng): number {
  let u = 0;
  while (u === 0) u = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

// ---------------------------------------------------------------------------
// FFT (iterative radix-2, in place) and convolution

export function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  if (n !== im.length || (n & (n - 1)) !== 0) throw new RangeError("fft size must be a power of two");
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] as number, re[i] as number];
      [im[i], im[j]] = [im[j] as number, im[i] as number];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const br = (re[b] as number) * cr - (im[b] as number) * ci;
        const bi = (re[b] as number) * ci + (im[b] as number) * cr;
        re[b] = (re[a] as number) - br;
        im[b] = (im[a] as number) - bi;
        re[a] = (re[a] as number) + br;
        im[a] = (im[a] as number) + bi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] = (re[i] as number) / n;
      im[i] = (im[i] as number) / n;
    }
  }
}

/** Linear convolution of x with h by FFT overlap-add. Output length x.length + h.length − 1. */
export function convolve(x: Float32Array, h: Float32Array | Float64Array): Float32Array<ArrayBuffer> {
  const out = new Float32Array(x.length + h.length - 1);
  if (x.length === 0 || h.length === 0) return out;
  const n = nextPow2(Math.max(2 * h.length, 4096));
  const block = n - h.length + 1;
  const hr = new Float64Array(n);
  const hi = new Float64Array(n);
  hr.set(h);
  fft(hr, hi);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let start = 0; start < x.length; start += block) {
    re.fill(0);
    im.fill(0);
    const end = Math.min(start + block, x.length);
    for (let i = start; i < end; i++) re[i - start] = x[i] as number;
    fft(re, im);
    for (let k = 0; k < n; k++) {
      const a = re[k] as number;
      const b = im[k] as number;
      re[k] = a * (hr[k] as number) - b * (hi[k] as number);
      im[k] = a * (hi[k] as number) + b * (hr[k] as number);
    }
    fft(re, im, true);
    const lim = Math.min(n, out.length - start);
    for (let i = 0; i < lim; i++) out[start + i] = (out[start + i] as number) + (re[i] as number);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Biquad filters (RBJ Audio EQ Cookbook), run in place in direct form I

export interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

const BUTTERWORTH_Q = Math.SQRT1_2;
/** Q values of the two sections of a 4th-order Butterworth filter. */
export const BUTTERWORTH4_Q = [0.5411961, 1.3065630] as const;

function normalised(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): Biquad {
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

export function lowpass(fs: number, f0: number, q = BUTTERWORTH_Q): Biquad {
  const w = (2 * Math.PI * f0) / fs;
  const alpha = Math.sin(w) / (2 * q);
  const c = Math.cos(w);
  return normalised((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha);
}

export function highpass(fs: number, f0: number, q = BUTTERWORTH_Q): Biquad {
  const w = (2 * Math.PI * f0) / fs;
  const alpha = Math.sin(w) / (2 * q);
  const c = Math.cos(w);
  return normalised((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha);
}

/** High shelf with gain `db` above f0 (shelf slope 1). */
export function highShelf(fs: number, f0: number, db: number): Biquad {
  const A = 10 ** (db / 40);
  const w = (2 * Math.PI * f0) / fs;
  const c = Math.cos(w);
  const alpha = (Math.sin(w) / 2) * Math.SQRT2;
  const s = 2 * Math.sqrt(A) * alpha;
  return normalised(
    A * (A + 1 + (A - 1) * c + s),
    -2 * A * (A - 1 + (A + 1) * c),
    A * (A + 1 + (A - 1) * c - s),
    A + 1 - (A - 1) * c + s,
    2 * (A - 1 - (A + 1) * c),
    A + 1 - (A - 1) * c - s,
  );
}

/** Butterworth low- or high-pass of order 2 or 4, as biquad sections. */
export function butterworth(kind: "lowpass" | "highpass", fs: number, f0: number, order: 2 | 4): Biquad[] {
  const make = kind === "lowpass" ? lowpass : highpass;
  return order === 2 ? [make(fs, f0)] : BUTTERWORTH4_Q.map((q) => make(fs, f0, q));
}

export function applyBiquads(x: Float32Array, sections: readonly Biquad[]): void {
  for (const f of sections) {
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const x0 = x[i] as number;
      const y0 = f.b0 * x0 + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2;
      x2 = x1;
      x1 = x0;
      y2 = y1;
      y1 = y0;
      x[i] = y0;
    }
  }
}

/** Magnitude response of a filter chain at frequency f, in dB. */
export function responseDb(sections: readonly Biquad[], fs: number, f: number): number {
  const w = (2 * Math.PI * f) / fs;
  let mag = 1;
  for (const s of sections) {
    // H(e^jw) = (b0 + b1 z^-1 + b2 z^-2) / (1 + a1 z^-1 + a2 z^-2)
    const nr = s.b0 + s.b1 * Math.cos(w) + s.b2 * Math.cos(2 * w);
    const ni = -s.b1 * Math.sin(w) - s.b2 * Math.sin(2 * w);
    const dr = 1 + s.a1 * Math.cos(w) + s.a2 * Math.cos(2 * w);
    const di = -s.a1 * Math.sin(w) - s.a2 * Math.sin(2 * w);
    mag *= Math.hypot(nr, ni) / Math.hypot(dr, di);
  }
  return 20 * Math.log10(mag);
}

// ---------------------------------------------------------------------------
// Resampling: windowed-sinc interpolation at an arbitrary ratio

const SINC_HALF = 16;

/**
 * Resamples x by `ratio` = output rate ÷ input rate, band-limited to the lower rate.
 * Models both a 44.1 kHz phone and the few-ppm clock mismatch between two devices.
 */
export function resample(x: Float32Array, ratio: number): Float32Array<ArrayBuffer> {
  if (!(ratio > 0)) throw new RangeError("ratio must be positive");
  const outLen = Math.floor(x.length * ratio);
  const out = new Float32Array(outLen);
  const cutoff = Math.min(1, ratio) * 0.97; // fraction of the input Nyquist kept
  const step = 1 / ratio;
  for (let i = 0; i < outLen; i++) {
    const t = i * step;
    const centre = Math.floor(t);
    let acc = 0;
    for (let k = centre - SINC_HALF + 1; k <= centre + SINC_HALF; k++) {
      if (k < 0 || k >= x.length) continue;
      const d = t - k;
      const arg = Math.PI * cutoff * d;
      const sinc = d === 0 ? 1 : Math.sin(arg) / arg;
      const win = 0.5 + 0.5 * Math.cos((Math.PI * d) / SINC_HALF); // Hann
      acc += (x[k] as number) * cutoff * sinc * win;
    }
    out[i] = acc;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Noise

export function rms(x: Float32Array, start = 0, end = x.length): number {
  let s = 0;
  for (let i = start; i < end; i++) s += (x[i] as number) * (x[i] as number);
  return Math.sqrt(s / Math.max(1, end - start));
}

/** Scales x in place to the given RMS. */
export function setRms(x: Float32Array, target: number): void {
  const now = rms(x);
  if (now === 0) return;
  const g = target / now;
  for (let i = 0; i < x.length; i++) x[i] = (x[i] as number) * g;
}

export function whiteNoise(n: number, r: Rng): Float32Array<ArrayBuffer> {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = gaussian(r);
  return out;
}

/** Pink (1/f) noise, Paul Kellet's refined filter: within ±0.05 dB from 10 Hz to Nyquist at 44.1 kHz and up. */
export function pinkNoise(n: number, r: Rng): Float32Array<ArrayBuffer> {
  const out = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = gaussian(r);
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
  }
  return out;
}

/**
 * Background talk: speech-shaped noise (the long-term speech spectrum: flat to about 500 Hz,
 * falling about 6–9 dB per octave above 1 kHz) with the slow level swings of a few talkers.
 */
export function babbleNoise(n: number, fs: number, r: Rng, talkers = 4): Float32Array<ArrayBuffer> {
  const out = whiteNoise(n, r);
  applyBiquads(out, [highpass(fs, 120), lowpass(fs, 700, 0.6), highShelf(fs, 3000, -6)]);
  // Each talker's syllable rate is 3–6 Hz; the envelope is the mean of their rectified swings.
  const phases = Array.from({ length: talkers }, () => ({ f: 3 + 3 * r(), p: 2 * Math.PI * r(), g: 0.5 + r() }));
  for (let i = 0; i < n; i++) {
    let env = 0;
    for (const t of phases) env += t.g * Math.max(0, Math.sin((2 * Math.PI * t.f * i) / fs + t.p));
    out[i] = (out[i] as number) * (0.25 + env / talkers);
  }
  return out;
}
