import { describe, expect, it } from "vitest";
import { encodeWav16, sequence } from "./wav";

describe("encodeWav16", () => {
  it("writes a valid 16-bit PCM mono header", () => {
    const wav = encodeWav16(new Float32Array([0, 1, -1, 0.5]), 48_000);
    const v = new DataView(wav.buffer);
    const text = (at: number, n: number) => String.fromCharCode(...wav.subarray(at, at + n));
    expect(wav.length).toBe(44 + 8);
    expect(text(0, 4)).toBe("RIFF");
    expect(v.getUint32(4, true)).toBe(wav.length - 8);
    expect(text(8, 8)).toBe("WAVEfmt ");
    expect(v.getUint16(20, true)).toBe(1);
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint32(24, true)).toBe(48_000);
    expect(v.getUint32(28, true)).toBe(96_000);
    expect(v.getUint16(34, true)).toBe(16);
    expect(text(36, 4)).toBe("data");
    expect(v.getUint32(40, true)).toBe(8);
    expect([0, 1, 2, 3].map((i) => v.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32768, 16384]);
  });

  it("clips out-of-range samples and rejects bad rates", () => {
    const v = new DataView(encodeWav16(new Float32Array([2, -3]), 8_000).buffer);
    expect([v.getInt16(44, true), v.getInt16(46, true)]).toEqual([32767, -32768]);
    expect(() => encodeWav16(new Float32Array(1), 0)).toThrow(RangeError);
  });
});

describe("sequence", () => {
  it("places clips with gaps and padding", () => {
    const out = sequence([new Float32Array([1, 1]), new Float32Array([2])], 1000, 3, 2);
    expect([...out]).toEqual([0, 0, 1, 1, 0, 0, 0, 2, 0, 0]);
  });
});
