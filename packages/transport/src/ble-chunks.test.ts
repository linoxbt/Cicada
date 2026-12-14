import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BLE_CHUNK_BYTES, Reassembler, chunkFrame } from "./ble-chunks";

const frameArb = fc.uint8Array({ minLength: 1, maxLength: 140 });

describe("Bluetooth chunks (A18)", () => {
  it("round-trips any frame in chunks of at most 20 bytes", () => {
    fc.assert(
      fc.property(frameArb, fc.integer({ min: 1, max: 255 }), fc.integer({ min: 0, max: 63 }), (frame, stream, counter) => {
        const { chunks } = chunkFrame(frame, stream, counter);
        expect(chunks.every((c) => c.length <= BLE_CHUNK_BYTES)).toBe(true);
        const r = new Reassembler();
        const out = chunks.map((c) => r.push(c));
        expect(out.slice(0, -1).every((x) => x === null)).toBe(true);
        expect(out.at(-1)).toEqual(frame);
      }),
    );
  });

  it("keeps two phones' frames apart when their chunks interleave", () => {
    fc.assert(
      fc.property(frameArb, frameArb, fc.array(fc.boolean(), { minLength: 20, maxLength: 20 }), (a, b, picks) => {
        const ca = chunkFrame(a, 7, 0).chunks;
        const cb = chunkFrame(b, 9, 30).chunks;
        const r = new Reassembler();
        const got: Uint8Array[] = [];
        let i = 0;
        let j = 0;
        for (const pickA of picks) {
          const c = (pickA && i < ca.length) || j >= cb.length ? ca[i++] : cb[j++];
          if (!c) break;
          const f = r.push(c);
          if (f) got.push(f);
        }
        while (i < ca.length) { const f = r.push(ca[i++]!); if (f) got.push(f); }
        while (j < cb.length) { const f = r.push(cb[j++]!); if (f) got.push(f); }
        expect(got).toHaveLength(2);
        expect(got).toContainEqual(a);
        expect(got).toContainEqual(b);
      }),
    );
  });

  it("drops a frame that lost a chunk, and the next frame still arrives", () => {
    const frame = new Uint8Array(60).map((_, i) => i);
    const first = chunkFrame(frame, 5, 0);
    const second = chunkFrame(frame.slice(0, 30), 5, first.counter);
    const r = new Reassembler();
    const got = [...first.chunks.filter((_, i) => i !== 1), ...second.chunks].map((c) => r.push(c)).filter(Boolean);
    expect(got).toEqual([frame.slice(0, 30)]);
    expect(r.dropped).toBeGreaterThan(0);
  });

  it("wraps the 6-bit counter", () => {
    const frame = new Uint8Array(100).fill(3);
    const { chunks, counter } = chunkFrame(frame, 1, 62);
    expect(counter).toBe((62 + chunks.length) % 64);
    expect(chunks.map((c) => new Reassembler().push(c) ?? null).at(0)).toBeNull();
    const r = new Reassembler();
    expect(chunks.map((c) => r.push(c)).at(-1)).toEqual(frame);
  });

  it("refuses frames larger than the limit", () => {
    const r = new Reassembler(40);
    const out = chunkFrame(new Uint8Array(80), 2, 0).chunks.map((c) => r.push(c));
    expect(out.every((x) => x === null)).toBe(true);
  });
});
