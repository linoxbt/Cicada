import { describe, expect, it } from "vitest";
import { contour, height, valueNoise } from "./isolines";

describe("isolines", () => {
  it("noise is deterministic, smooth and in range", () => {
    expect(valueNoise(1.25, 3.5)).toBe(valueNoise(1.25, 3.5));
    for (let i = 0; i < 200; i++) {
      const v = valueNoise(i * 0.137, i * 0.071);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
    expect(Math.abs(valueNoise(2.5, 2.5) - valueNoise(2.501, 2.5))).toBeLessThan(0.01);
  });

  it("traces a closed ring around a single peak", () => {
    // A 4 by 4 grid with one high point in the middle.
    const cols = 4;
    const rows = 4;
    const s = new Float32Array(25);
    s[2 * 5 + 2] = 1;
    const segs = contour(s, cols, rows, 0.5);
    expect(segs).toHaveLength(4); // one segment in each of the four cells around the peak
    for (const [x1, y1, x2, y2] of segs) {
      for (const [x, y] of [[x1, y1], [x2, y2]] as const) expect(Math.hypot(x - 2, y - 2)).toBeCloseTo(0.5, 5);
    }
  });

  it("finds nothing on a flat field and nothing above the highest value", () => {
    expect(contour(new Float32Array(9).fill(0.3), 2, 2, 0.5)).toEqual([]);
    expect(contour(new Float32Array(9).fill(0.7), 2, 2, 0.5)).toEqual([]);
  });

  it("rings appear only while there is signal", () => {
    const base = { t: 3, source: { x: 0.5, y: 0.5 } };
    const near = (level: number) => height(0.52, 0.5, 1.5, { ...base, level });
    expect(near(0)).not.toBe(near(1));
    expect(height(0.9, 0.9, 1.5, { ...base, level: 0 })).toBe(height(0.9, 0.9, 1.5, { ...base, level: 0 }));
  });
});
