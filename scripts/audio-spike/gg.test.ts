// Audio without air (SPEC §16 integration test 4, early version): encode spike frames with
// ggwave and feed the waveform straight into decode. Proves the bindings, sizes and binary
// safety in Node before any speaker or microphone is involved.

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { GgwaveModule } from "ggwave";
import { BAND_PROTOCOLS, BINARY_FRAME_BYTES, GGWAVE_MAX_BYTES, PROTOCOLS, SPEC_FRAME_SIZES, bandOf, buildFrame, type SpikeHeader, type SpikeProtocol } from "./core";
import { MAX_LIVE_MODEMS, allProtocolKeys, createModem, decodeWaveform, liveModems, loadGgwave, type Modem } from "@cicada/transport-audio/modem";

const SR = 48_000;
let gg: GgwaveModule;
const modems: Modem[] = [];
// Receivers listen to one band, as the spike page and Cicada do (listening to all six
// protocols costs ggwave reliability: BENCHMARKS.md §4).
const modem = (dss: boolean, rx: readonly SpikeProtocol[] = BAND_PROTOCOLS.audible) => {
  const m = createModem(gg, { sampleRate: SR, dss, rxProtocols: rx });
  modems.push(m);
  return m;
};

beforeAll(async () => {
  gg = await loadGgwave();
});
// ggwave aborts on a 5th live instance, so every test frees what it created.
afterEach(() => modems.splice(0).forEach((m) => m.dispose()));

const header = (over: Partial<SpikeHeader>): SpikeHeader => ({
  runId: 42, settingId: 0, index: 0, count: 20, protocol: "AUDIBLE_FAST", dss: false, kind: "random", volume: 25, gapMs: 150, ...over,
});

describe("ggwave bindings", () => {
  it("lists protocol keys without the Emscripten `values` key", () => {
    const keys = allProtocolKeys(gg);
    expect(keys).toContain("GGWAVE_PROTOCOL_AUDIBLE_FAST");
    expect(keys).not.toContain("values");
    expect(keys.every((k) => k.startsWith("GGWAVE_PROTOCOL_"))).toBe(true);
  });

  // Measured Dec 11 (no air, 40 random payloads per cell): frames of 60 B or less always
  // decode; at 100-140 B ggwave itself drops up to ~7% of frames on NORMAL and with DSS.
  // What must always hold: a frame either decodes byte-exact or not at all.
  for (const dss of [false, true]) {
    for (const protocol of PROTOCOLS) {
      it(`round-trips spike frames: ${protocol}${dss ? " + DSS" : ""}`, () => {
        const m = modem(dss, BAND_PROTOCOLS[bandOf(protocol)]);
        for (const size of [...SPEC_FRAME_SIZES, GGWAVE_MAX_BYTES]) {
          const trials = 12;
          let decoded = 0;
          for (let i = 0; i < trials; i++) {
            const frame = buildFrame(header({ protocol, dss, settingId: size, index: i }), size);
            const got = decodeWaveform(m, m.encode(frame, protocol, 25));
            expect(got.length).toBeLessThanOrEqual(1);
            if (got.length === 1) {
              expect(Array.from(got[0]!)).toEqual(Array.from(frame)); // never a wrong decode
              decoded++;
            }
          }
          if (size <= 60) expect(decoded, `${size} B`).toBe(trials);
          else expect(decoded, `${size} B`).toBeGreaterThanOrEqual(trials - 2);
        }
      });
    }
  }

  it("is binary safe: both halves of the 0-255 pair decode byte for byte", () => {
    const m = modem(false);
    for (const index of [0, 1]) {
      const frame = buildFrame(header({ kind: "binary", count: 2, index }), BINARY_FRAME_BYTES);
      const [got] = decodeWaveform(m, m.encode(frame, "AUDIBLE_FAST", 25));
      expect(got).toBeInstanceOf(Uint8Array);
      expect(Array.from(got!)).toEqual(Array.from(frame));
    }
  });

  it("decodes only the protocols it was created for", () => {
    const fastOnly = modem(false, ["AUDIBLE_FAST"]);
    const frame = buildFrame(header({}), 20);
    expect(decodeWaveform(fastOnly, fastOnly.encode(frame, "AUDIBLE_FAST", 25))).toHaveLength(1);
    expect(decodeWaveform(fastOnly, fastOnly.encode(frame, "AUDIBLE_NORMAL", 25))).toHaveLength(0);
  });

  it("enforces the 140-byte limit that ggwave itself does not", () => {
    const m = modem(false);
    expect(() => m.encode(new Uint8Array(GGWAVE_MAX_BYTES + 1), "AUDIBLE_FAST", 25)).toThrow(RangeError);
    expect(() => m.encode(new Uint8Array(0), "AUDIBLE_FAST", 25)).toThrow(RangeError);
    expect(() => m.encode(new Uint8Array(10), "AUDIBLE_FAST", 0)).toThrow(RangeError);
  });

  it("reports airtime that grows with size and shrinks with faster protocols", () => {
    const m = modem(false);
    const fast = SPEC_FRAME_SIZES.map((n) => m.airtimeMs("AUDIBLE_FAST", n));
    expect(fast[0]!).toBeLessThan(fast[1]!);
    expect(fast[1]!).toBeLessThan(fast[2]!);
    expect(m.airtimeMs("AUDIBLE_FASTEST", 60)).toBeLessThan(m.airtimeMs("AUDIBLE_FAST", 60));
    expect(m.airtimeMs("AUDIBLE_FAST", 60)).toBeLessThan(m.airtimeMs("AUDIBLE_NORMAL", 60));
    // Matches the Dec 11 measurement in SPEC §21 (AUDIBLE_FAST, 20 B ≈ 2.09 s).
    expect(m.airtimeMs("AUDIBLE_FAST", 20)).toBeCloseTo(2090, -2);
  });

  it("refuses a 5th live instance instead of letting ggwave abort the module", () => {
    for (let i = 0; i < MAX_LIVE_MODEMS; i++) modem(false);
    expect(() => modem(false)).toThrow(/live instances/);
    modems.splice(0).forEach((m) => m.dispose());
    expect(liveModems(gg)).toBe(0);
    // The module still works after the refusal.
    const m = modem(true);
    const frame = buildFrame(header({ dss: true }), 20);
    expect(decodeWaveform(m, m.encode(frame, "AUDIBLE_FAST", 25))).toHaveLength(1);
  });

  it("decodes at a 44.1 kHz capture rate when fed rate-scaled chunks", () => {
    for (const protocol of PROTOCOLS) {
      const m = createModem(gg, { sampleRate: 44_100, dss: false, rxProtocols: BAND_PROTOCOLS[bandOf(protocol)] });
      try {
        expect(m.captureChunk).toBe(941);
        const frame = buildFrame(header({ protocol }), 60);
        const got = decodeWaveform(m, m.encode(frame, protocol, 25));
        expect(got.map((g) => Array.from(g)), protocol).toEqual([Array.from(frame)]);
      } finally {
        m.dispose(); // six protocols would pass ggwave's 4-instance limit
      }
    }
  });

  it("uses 1024-sample chunks at 48 kHz, as the spec assumes", () => {
    expect(modem(false).captureChunk).toBe(1024);
  });
});
