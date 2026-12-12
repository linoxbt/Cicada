import { describe, expect, it } from "vitest";
import {
  BUTTERWORTH4_Q, applyBiquads, babbleNoise, butterworth, convolve, fft, highShelf, pinkNoise, resample, responseDb, rms, rng, whiteNoise,
} from "./dsp";
import { LIVING_ROOM, SOURCE_RATE, calibratedReflection, measureRt60, placement, reflectionCoefficient, roomImpulseResponse, splToRms } from "./channel";

const tone = (n: number, f: number, fs: number) => Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * f * i) / fs));

/** Frequency of the strongest bin, by a direct DFT scan (slow but independent of fft()). */
function peakHz(x: Float32Array, fs: number, lo: number, hi: number, step = 5): number {
  let best = 0;
  let bestF = lo;
  for (let f = lo; f <= hi; f += step) {
    let re = 0;
    let im = 0;
    for (let i = 0; i < x.length; i++) {
      re += (x[i] as number) * Math.cos((2 * Math.PI * f * i) / fs);
      im -= (x[i] as number) * Math.sin((2 * Math.PI * f * i) / fs);
    }
    const p = re * re + im * im;
    if (p > best) [best, bestF] = [p, f];
  }
  return bestF;
}

describe("fft and convolution", () => {
  it("matches a direct DFT and inverts exactly", () => {
    const r = rng(1);
    const n = 64;
    const x = Array.from({ length: n }, () => r() - 0.5);
    const re = Float64Array.from(x);
    const im = new Float64Array(n);
    fft(re, im);
    for (const k of [0, 1, 7, 31, 63]) {
      let dr = 0;
      let di = 0;
      x.forEach((v, t) => {
        dr += v * Math.cos((2 * Math.PI * k * t) / n);
        di -= v * Math.sin((2 * Math.PI * k * t) / n);
      });
      expect(re[k]).toBeCloseTo(dr, 9);
      expect(im[k]).toBeCloseTo(di, 9);
    }
    fft(re, im, true);
    x.forEach((v, t) => expect(re[t]).toBeCloseTo(v, 12));
  });

  it("convolves like the direct sum, across block boundaries", () => {
    const r = rng(2);
    const x = Float32Array.from({ length: 10_000 }, () => r() - 0.5);
    const h = Float64Array.from({ length: 3001 }, () => r() - 0.5);
    const y = convolve(x, h);
    expect(y.length).toBe(x.length + h.length - 1);
    for (const n of [0, 1500, 3000, 4095, 4096, 9999, 12_999]) {
      let d = 0;
      for (let k = 0; k < h.length; k++) if (n - k >= 0 && n - k < x.length) d += (h[k] as number) * (x[n - k] as number);
      expect(y[n]).toBeCloseTo(d, 3);
    }
  });
});

describe("filters", () => {
  it("Butterworth sections are −3 dB at the corner and fall 24 dB per octave at 4th order", () => {
    const lp = butterworth("lowpass", SOURCE_RATE, 4000, 4);
    expect(lp.length).toBe(BUTTERWORTH4_Q.length);
    expect(responseDb(lp, SOURCE_RATE, 4000)).toBeCloseTo(-3.01, 1);
    expect(responseDb(lp, SOURCE_RATE, 500)).toBeCloseTo(0, 1);
    expect(responseDb(lp, SOURCE_RATE, 8000) - responseDb(lp, SOURCE_RATE, 16_000)).toBeGreaterThan(20);
    const hp = butterworth("highpass", SOURCE_RATE, 300, 2);
    expect(responseDb(hp, SOURCE_RATE, 300)).toBeCloseTo(-3.01, 1);
    expect(responseDb(hp, SOURCE_RATE, 5000)).toBeCloseTo(0, 1);
  });

  it("a high shelf reaches its gain well above the corner and leaves the bass alone", () => {
    const s = [highShelf(SOURCE_RATE, 8000, -10)];
    expect(responseDb(s, SOURCE_RATE, 200)).toBeCloseTo(0, 1);
    expect(responseDb(s, SOURCE_RATE, 20_000)).toBeCloseTo(-10, 0);
  });

  it("running a filter on a tone gives the gain its response predicts", () => {
    const f = butterworth("lowpass", SOURCE_RATE, 4000, 4);
    for (const hz of [1000, 4000, 8000]) {
      const x = tone(48_000, hz, SOURCE_RATE);
      applyBiquads(x, f);
      const measured = 20 * Math.log10(rms(x, 4800) / Math.SQRT1_2);
      expect(measured).toBeCloseTo(responseDb(f, SOURCE_RATE, hz), 0);
    }
  });
});

describe("resampling", () => {
  it("48 → 44.1 kHz keeps a tone's pitch and level", () => {
    const y = resample(tone(9600, 3000, 48_000), 44_100 / 48_000);
    expect(y.length).toBe(8820);
    expect(peakHz(y.subarray(400, 4496), 44_100, 2900, 3100)).toBe(3000);
    expect(rms(y, 400, 8400)).toBeCloseTo(Math.SQRT1_2, 2);
  });

  it("a clock 100 ppm fast shifts pitch by 100 ppm", () => {
    // Played at 48 kHz, captured by a clock that runs fast: the tone reads as lower.
    const y = resample(tone(48_000, 5000, 48_000), 1 + 100e-6);
    expect(y.length).toBe(48_004);
    expect(peakHz(y.subarray(1000, 41_000), 48_000, 4998, 5001, 0.1)).toBeCloseTo(5000 / (1 + 100e-6), 1);
  });
});

describe("noise", () => {
  it("pink noise has equal power per octave; white noise gains 3 dB per octave", () => {
    const fs = SOURCE_RATE;
    const bandLevel = (x: Float32Array, lo: number) => {
      const y = Float32Array.from(x);
      applyBiquads(y, [...butterworth("highpass", fs, lo, 4), ...butterworth("lowpass", fs, lo * 2, 4)]);
      return 20 * Math.log10(rms(y, 4800));
    };
    const pink = pinkNoise(fs * 4, rng(3));
    expect(Math.abs(bandLevel(pink, 500) - bandLevel(pink, 4000))).toBeLessThan(1.5);
    const white = whiteNoise(fs * 4, rng(4));
    expect(bandLevel(white, 4000) - bandLevel(white, 500)).toBeCloseTo(3 * 3, -1); // +3 dB per octave of bandwidth
  });

  it("babble has most of its energy below 1 kHz and a level that swings", () => {
    const fs = SOURCE_RATE;
    const b = babbleNoise(fs * 4, fs, rng(5));
    const lowShare = (() => {
      const y = Float32Array.from(b);
      applyBiquads(y, butterworth("lowpass", fs, 1000, 4));
      return rms(y) ** 2 / rms(b) ** 2;
    })();
    expect(lowShare).toBeGreaterThan(0.6);
    const windows = Array.from({ length: 40 }, (_, i) => rms(b, i * 4800, (i + 1) * 4800));
    expect(Math.max(...windows) / Math.min(...windows)).toBeGreaterThan(2);
  });

  it("seeds repeat exactly", () => {
    expect(Array.from(pinkNoise(16, rng(9)))).toEqual(Array.from(pinkNoise(16, rng(9))));
  });
});

describe("room", () => {
  it("sets β from RT60 by Sabine's formula", () => {
    // V = 54 m³, S = 88.6 m², α = 0.161 × 54 / (88.6 × 0.5) = 0.196
    expect(reflectionCoefficient(LIVING_ROOM)).toBeCloseTo(Math.sqrt(1 - 0.19625), 3);
  });

  it("puts the direct sound at the right delay with 1/d gain", () => {
    const { source, mic } = placement(LIVING_ROOM, 1);
    const d = Math.hypot(mic[0] - source[0], mic[1] - source[1], mic[2] - source[2]);
    const h = roomImpulseResponse(LIVING_ROOM, source, mic);
    const expected = Math.round((d / 343) * SOURCE_RATE);
    let peak = 0;
    for (let i = 1; i < h.length; i++) if (Math.abs(h[i] as number) > Math.abs(h[peak] as number)) peak = i;
    expect(Math.abs(peak - expected)).toBeLessThanOrEqual(1);
    // A fractional delay spreads the impulse over neighbouring samples: their sum is the gain.
    // The first reflection (the table) arrives about 2.5 ms later, outside this window.
    let sum = 0;
    for (let i = peak - 8; i <= peak + 8; i++) sum += h[i] as number;
    expect(sum).toBeCloseTo(1 / d, 2);
  });

  it("Sabine's β leaves the image model too reverberant; the calibrated β hits the target", () => {
    const { source, mic } = placement(LIVING_ROOM, 1);
    const sabine = measureRt60(roomImpulseResponse(LIVING_ROOM, source, mic, SOURCE_RATE, 0.8));
    expect(sabine).toBeGreaterThan(0.6);
    const beta = calibratedReflection(LIVING_ROOM, source, mic);
    expect(beta).toBeLessThan(reflectionCoefficient(LIVING_ROOM));
    expect(measureRt60(roomImpulseResponse(LIVING_ROOM, source, mic, SOURCE_RATE, 0.8, beta))).toBeCloseTo(0.5, 1);
  });

  it("maps 94 dB SPL to −26 dBFS RMS", () => {
    expect(20 * Math.log10(splToRms(94))).toBeCloseTo(-26, 9);
  });
});
