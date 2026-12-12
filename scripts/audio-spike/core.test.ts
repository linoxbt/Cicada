import { describe, expect, it } from "vitest";
import {
  BINARY_FRAME_BYTES,
  GGWAVE_MAX_BYTES,
  HEADER_BYTES,
  MIN_FRAME_BYTES,
  PROTOCOLS,
  ReceiverStats,
  ULTRASOUND_PROTOCOLS,
  protocolLabel,
  SPEC_FRAME_SIZES,
  bestSetting,
  buildFrame,
  crc8,
  framesOf,
  parseFrame,
  planSweep,
  summaryCsv,
  toCsv,
  type SpikeHeader,
} from "./core";

const header = (over: Partial<SpikeHeader> = {}): SpikeHeader => ({
  runId: 7,
  settingId: 3,
  index: 0,
  count: 20,
  protocol: "AUDIBLE_FAST",
  dss: false,
  kind: "random",
  volume: 25,
  gapMs: 150,
  ...over,
});

describe("crc8", () => {
  it("matches the CRC-8/SMBUS check value", () => {
    expect(crc8(new TextEncoder().encode("123456789"))).toBe(0xf4);
    expect(crc8(new Uint8Array(0))).toBe(0);
  });

  it("detects every single-bit flip in a full-size frame", () => {
    const f = buildFrame(header(), GGWAVE_MAX_BYTES);
    const good = crc8(f, 0, f.length - 1);
    for (let byte = 0; byte < f.length - 1; byte++) {
      for (let bit = 0; bit < 8; bit++) {
        const g = f.slice();
        g[byte] = (g[byte] as number) ^ (1 << bit);
        expect(crc8(g, 0, g.length - 1)).not.toBe(good);
      }
    }
  });
});

describe("spike frames", () => {
  it("round-trips every protocol, DSS flag and spec frame size", () => {
    for (const protocol of PROTOCOLS) {
      for (const dss of [false, true]) {
        for (const size of SPEC_FRAME_SIZES) {
          const h = header({ protocol, dss, index: 19 });
          const p = parseFrame(buildFrame(h, size));
          expect(p).toEqual({ ok: true, header: h, frameBytes: size, exact: true });
        }
      }
    }
  });

  it("binary pair carries all 256 byte values exactly once", () => {
    const h = header({ kind: "binary", count: 2 });
    const seen = new Set<number>();
    for (const index of [0, 1]) {
      const f = buildFrame({ ...h, index }, BINARY_FRAME_BYTES);
      expect(parseFrame(f)).toMatchObject({ ok: true, exact: true });
      for (const b of f.subarray(HEADER_BYTES, f.length - 1)) seen.add(b);
    }
    expect(seen.size).toBe(256);
  });

  it("payloads differ between frames and depend on run, setting and index", () => {
    const a = buildFrame(header({ index: 0 }), 60).subarray(HEADER_BYTES, -1);
    const b = buildFrame(header({ index: 1 }), 60).subarray(HEADER_BYTES, -1);
    const c = buildFrame(header({ runId: 8 }), 60).subarray(HEADER_BYTES, -1);
    expect(a).not.toEqual(b);
    expect(a).not.toEqual(c);
  });

  it("rejects short, long, corrupted and malformed frames", () => {
    expect(parseFrame(new Uint8Array(MIN_FRAME_BYTES - 1))).toMatchObject({ ok: false, reason: "short" });
    expect(parseFrame(new Uint8Array(GGWAVE_MAX_BYTES + 1))).toMatchObject({ ok: false, reason: "long" });
    const f = buildFrame(header(), 60);
    const bad = f.slice();
    bad[20] = (bad[20] as number) ^ 0xff;
    expect(parseFrame(bad)).toMatchObject({ ok: false, reason: "crc" });
    const noMagic = f.slice();
    noMagic[0] = 0x00;
    noMagic[noMagic.length - 1] = crc8(noMagic, 0, noMagic.length - 1);
    expect(parseFrame(noMagic)).toMatchObject({ ok: false, reason: "magic" });
    const badIndex = f.slice();
    badIndex[3] = 25; // index >= count
    badIndex[badIndex.length - 1] = crc8(badIndex, 0, badIndex.length - 1);
    expect(parseFrame(badIndex)).toMatchObject({ ok: false, reason: "fields" });
  });

  it("refuses to build frames ggwave would silently mangle", () => {
    expect(() => buildFrame(header(), GGWAVE_MAX_BYTES + 1)).toThrow(RangeError);
    expect(() => buildFrame(header(), MIN_FRAME_BYTES - 1)).toThrow(RangeError);
    expect(() => buildFrame(header({ volume: 0 }), 20)).toThrow(RangeError);
    expect(() => buildFrame(header({ index: 20 }), 20)).toThrow(RangeError);
    expect(() => buildFrame(header({ kind: "binary", count: 2 }), 60)).toThrow(RangeError);
  });

  it("lays out the flags byte: bits 0-2 protocol, bit 3 DSS, bit 4 binary", () => {
    expect(buildFrame(header({ protocol: "AUDIBLE_NORMAL" }), 20)[5]).toBe(0x00);
    expect(buildFrame(header({ protocol: "ULTRASOUND_FASTEST", dss: true }), 20)[5]).toBe(0x05 | 0x08);
    expect(buildFrame(header({ protocol: "ULTRASOUND_NORMAL", kind: "binary", count: 2 }), BINARY_FRAME_BYTES)[5]).toBe(0x03 | 0x10);
    for (const protocol of ULTRASOUND_PROTOCOLS) {
      expect(parseFrame(buildFrame(header({ protocol, dss: true }), 60))).toMatchObject({ ok: true, exact: true, header: { protocol, dss: true } });
    }
  });

  it("rejects protocol indices past the list and set reserved bits", () => {
    for (const flags of [0x06, 0x07, 0x20, 0x80]) {
      const f = buildFrame(header(), 20);
      f[5] = flags;
      f[f.length - 1] = crc8(f, 0, f.length - 1);
      expect(parseFrame(f), `flags ${flags}`).toMatchObject({ ok: false, reason: "fields" });
    }
  });

  it("labels protocols briefly", () => {
    expect(protocolLabel("AUDIBLE_FAST")).toBe("fast");
    expect(protocolLabel("ULTRASOUND_FASTEST")).toBe("ultra fastest");
  });

  it("flags a CRC-valid frame whose payload is not the expected one", () => {
    const f = buildFrame(header(), 60);
    f[HEADER_BYTES] = (f[HEADER_BYTES] as number) ^ 1;
    f[f.length - 1] = crc8(f, 0, f.length - 1);
    expect(parseFrame(f)).toMatchObject({ ok: true, exact: false });
  });
});

describe("planSweep", () => {
  const base = { runId: 9, protocols: PROTOCOLS, dss: false, frameSizes: SPEC_FRAME_SIZES, volume: 25, framesPerSetting: 20, gapMs: 150, includeBinary: true };

  it("plans protocols × sizes plus one binary pair per protocol, with unique ids", () => {
    const plan = planSweep(base);
    expect(plan).toHaveLength(PROTOCOLS.length * SPEC_FRAME_SIZES.length + PROTOCOLS.length);
    expect(new Set(plan.map((s) => s.settingId)).size).toBe(plan.length);
    expect(plan.filter((s) => s.kind === "binary").every((s) => s.count === 2 && s.frameBytes === BINARY_FRAME_BYTES)).toBe(true);
    expect(framesOf(9, plan[0]!)).toHaveLength(20);
  });

  it("rejects empty or invalid sweeps before any audio plays", () => {
    expect(() => planSweep({ ...base, protocols: [] })).toThrow();
    expect(() => planSweep({ ...base, frameSizes: [], includeBinary: false })).toThrow();
    expect(() => planSweep({ ...base, frameSizes: [141] })).toThrow();
    expect(() => planSweep({ ...base, framesPerSetting: 0 })).toThrow();
  });
});

describe("ReceiverStats", () => {
  const airtime = () => 2000;

  it("counts unique frames, ignores duplicates and computes effective throughput", () => {
    const stats = new ReceiverStats();
    const h = header({ count: 4, gapMs: 150 });
    const frames = [0, 1, 2, 3].map((index) => buildFrame({ ...h, index }, 20));
    stats.record(frames[0]!, 1000);
    stats.record(frames[1]!, 3150);
    stats.record(frames[1]!, 3200); // duplicate
    stats.record(frames[3]!, 7450); // index 2 lost
    const bad = frames[2]!.slice();
    bad[9] = (bad[9] as number) ^ 1;
    stats.record(bad, 5300);

    const [row] = stats.summary(airtime);
    expect(row).toMatchObject({ expected: 4, crcPass: 3, exact: 3, successRate: 0.75, airtimeMs: 2000 });
    expect(row!.effectiveBytesPerSec).toBeCloseTo((20 * 0.75) / 2.15, 6);
    expect(row!.observedMsPerFrame).toBeCloseTo(2150, 6);
    expect(stats.rejectedCounts.plain.crc).toBe(1);
    expect(stats.rejectedCounts.dss.crc).toBe(0);
    expect(stats.frameLog.filter((f) => f.duplicate)).toHaveLength(1);
  });

  it("treats a rejected decode beside a valid one in the same chunk as a shadow, not corruption", () => {
    const stats = new ReceiverStats();
    const good = buildFrame(header({ dss: true }), 20);
    const scrambled = good.map((b, i) => b ^ (i * 37 + 11)); // what the wrong-mode decoder returns
    const [shadow, ok] = stats.recordChunk(
      [
        { decoder: "plain", bytes: scrambled },
        { decoder: "dss", bytes: good },
      ],
      100,
    );
    expect(ok).toMatchObject({ decoder: "dss", result: "ok", shadow: false });
    expect(shadow).toMatchObject({ decoder: "plain", shadow: true });
    expect(shadow!.result).not.toBe("ok");
    expect(stats.shadowCount).toBe(1);
    expect(Object.values(stats.rejectedCounts.plain).every((n) => n === 0)).toBe(true);

    // With no valid sibling, the same bytes count against their decoder.
    stats.recordChunk([{ decoder: "plain", bytes: scrambled }], 200);
    expect(Object.values(stats.rejectedCounts.plain).reduce((a, b) => a + b, 0)).toBe(1);
    stats.reset();
    expect(stats.shadowCount).toBe(0);
    expect(stats.frameLog).toHaveLength(0);
  });

  it("keeps settings from different runs apart", () => {
    const stats = new ReceiverStats();
    stats.record(buildFrame(header({ runId: 1 }), 20), 0);
    stats.record(buildFrame(header({ runId: 2 }), 20), 0);
    expect(stats.summary(airtime)).toHaveLength(2);
  });

  it("bestSetting picks the fastest random setting at or above 95%", () => {
    const stats = new ReceiverStats();
    const mk = (settingId: number, size: number, received: number) => {
      for (let i = 0; i < received; i++) stats.record(buildFrame(header({ settingId, index: i, count: 20 }), size), i);
    };
    mk(0, 20, 20); // 100%, small
    mk(1, 120, 19); // 95%, large: faster
    mk(2, 120, 18); // 90%: excluded
    const best = bestSetting(stats.summary((_p, bytes) => bytes * 60));
    expect(best?.settingId).toBe(1);
    expect(bestSetting([])).toBeNull();
  });
});

describe("csv", () => {
  it("escapes quotes, commas and newlines", () => {
    expect(toCsv(["a", "b"], [['x,"y"', "line\nbreak"], [1.5, null]])).toBe('a,b\r\n"x,""y""","line\nbreak"\r\n1.500,\r\n');
  });

  it("summary CSV has one header row and one row per setting", () => {
    const stats = new ReceiverStats();
    stats.record(buildFrame(header(), 20), 0);
    const csv = summaryCsv({ device: "phone", distance: "1 m", room: "quiet, closed" }, stats.summary(() => 1000));
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('"quiet, closed"');
  });
});
