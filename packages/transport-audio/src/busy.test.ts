import { describe, expect, it } from "vitest";
import { BandLevel, BusyDetector } from "./busy";

const FS = 48_000;
const CHUNK = 1024;
const CHUNK_MS = (CHUNK / FS) * 1000;

/** Chunks of a sine at `hz` with amplitude `amp`, over white noise of RMS `noise`. */
function* chunks(seconds: number, hz: number, amp: number, noise: number, seed = 1): Generator<Float32Array> {
  let s = seed;
  const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
  const n = Math.round((seconds * FS) / CHUNK);
  let t = 0;
  for (let c = 0; c < n; c++) {
    const x = new Float32Array(CHUNK);
    for (let i = 0; i < CHUNK; i++, t++) x[i] = amp * Math.sin((2 * Math.PI * hz * t) / FS) + noise * Math.sqrt(3) * rand();
    yield x;
  }
}

describe("BandLevel", () => {
  it("measures the audible band and rejects what lies outside it", () => {
    const level = (hz: number) => {
      const b = new BandLevel(FS, "audible");
      let last = 0;
      for (const c of chunks(0.5, hz, 0.1, 0)) last = b.level(c);
      return last;
    };
    expect(level(4000)).toBeGreaterThan(0.06); // in band: about 0.1/√2
    expect(level(300)).toBeLessThan(0.002); // room rumble, voice fundamentals
    expect(level(16_000)).toBeLessThan(0.01); // the ultrasound band
  });
});

/** Runs a detector over a level script; returns the busy state per chunk. */
function run(d: BusyDetector, b: BandLevel, parts: [seconds: number, hz: number, amp: number][], noise = 0.001): boolean[] {
  const out: boolean[] = [];
  let seed = 1;
  for (const [sec, hz, amp] of parts) for (const c of chunks(sec, hz, amp, noise, seed++)) out.push(d.push(b.level(c)));
  return out;
}
const at = (states: boolean[], seconds: number) => states[Math.floor((seconds * 1000) / CHUNK_MS)];

describe("BusyDetector", () => {
  it("turns busy within 3 chunks of a tone and idle after the hangover", () => {
    const d = new BusyDetector(CHUNK_MS);
    const s = run(d, new BandLevel(FS, "audible"), [[2, 0, 0], [1, 4000, 0.02], [1, 0, 0]]);
    const toneStart = Math.round(2000 / CHUNK_MS);
    expect(s.slice(0, toneStart).some(Boolean)).toBe(false);
    const firstBusy = s.indexOf(true);
    expect(firstBusy - toneStart).toBeGreaterThanOrEqual(2);
    expect(firstBusy - toneStart).toBeLessThanOrEqual(4);
    expect(at(s, 2.9)).toBe(true);
    expect(at(s, 3.1)).toBe(true); // inside the 250 ms hangover
    expect(at(s, 3.5)).toBe(false);
  });

  it("stays busy through a long transmission and the short gaps of a message", () => {
    const d = new BusyDetector(CHUNK_MS);
    // 1 s quiet, then frames of 8 s with 150 ms gaps, as a sender transmits a message.
    const parts: [number, number, number][] = [[1, 0, 0]];
    for (let i = 0; i < 4; i++) parts.push([8, 4000, 0.02], [0.15, 0, 0]);
    const s = run(d, new BandLevel(FS, "audible"), parts);
    const from = Math.round(1100 / CHUNK_MS);
    expect(s.slice(from).every(Boolean)).toBe(true);
  });

  it("learns a lasting rise in room noise within its window, then sees tones above it", () => {
    const d = new BusyDetector(CHUNK_MS, { floorWindowMs: 3000 });
    const b = new BandLevel(FS, "audible");
    const quiet = run(d, b, [[2, 0, 0]], 0.0005);
    const noisy = run(d, b, [[6, 0, 0]], 0.004);
    expect(quiet.some(Boolean)).toBe(false);
    expect(noisy.slice(-50).some(Boolean)).toBe(false); // the new floor is learned
    const tone = run(d, b, [[1, 4000, 0.05]], 0.004);
    expect(tone.slice(10).every(Boolean)).toBe(true);
  });

  it("relearns ordinary room noise within a window after the microphone was covered (audit A6)", () => {
    // A covered microphone gives near silence and drags the floor down; the room's ordinary noise
    // then reads as loud. The floor must come back on its own, or the side stays "busy" and never
    // replies. This is why loud chunks still feed the floor (see the note in busy.ts).
    const d = new BusyDetector(CHUNK_MS, { floorWindowMs: 3000 });
    const b = new BandLevel(FS, "audible");
    run(d, b, [[2, 0, 0]], 0.002);
    run(d, b, [[1, 0, 0]], 0.00001); // covered
    const after = run(d, b, [[5, 0, 0]], 0.002);
    expect(after.slice(-Math.round(1000 / CHUNK_MS)).some(Boolean)).toBe(false);
  });

  it("ignores chunks while this side plays or its echo rings", () => {
    const d = new BusyDetector(CHUNK_MS);
    const b = new BandLevel(FS, "audible");
    run(d, b, [[1, 0, 0]]);
    let any = false;
    for (const c of chunks(1, 4000, 0.5, 0.001)) any ||= d.push(b.level(c), true);
    expect(any).toBe(false);
    // And the floor did not learn our own loud signal: a remote tone is still seen.
    const after = run(d, b, [[0.5, 4000, 0.02]]);
    expect(after.slice(5).every(Boolean)).toBe(true);
  });
});
