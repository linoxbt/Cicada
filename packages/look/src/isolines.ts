// Contour lines of a slowly drifting terrain, with rings that spread from a sound source while
// a signal is on the air. Pure: a field, the marching-squares tracer and a frame painter, so the
// geometry is unit-tested without a browser.

/** Deterministic hash noise in [0, 1) for integer lattice points. */
function hash(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Smooth value noise in [0, 1). */
export function valueNoise(x: number, y: number, seed = 1): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const sx = smooth(x - x0);
  const sy = smooth(y - y0);
  const a = hash(x0, y0, seed);
  const b = hash(x0 + 1, y0, seed);
  const c = hash(x0, y0 + 1, seed);
  const d = hash(x0 + 1, y0 + 1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

export interface FieldParams {
  /** Seconds since the start: the terrain drifts with it. */
  t: number;
  /** 0..1, how loud the signal is now: raises the rings from the source. */
  level: number;
  /** Where the sound comes from, as fractions of the width and height. */
  source: { x: number; y: number };
  seed?: number;
}

/** The terrain's height at (u, v), both in 0..1 of the canvas, with aspect `aspect` (w / h). */
export function height(u: number, v: number, aspect: number, p: FieldParams): number {
  const seed = p.seed ?? 7;
  const x = u * aspect * 2.2;
  const y = v * 2.2;
  const drift = p.t * 0.018;
  let h = valueNoise(x + drift, y - drift * 0.6, seed) * 0.62 + valueNoise(x * 2.1 - drift, y * 2.1 + drift, seed + 1) * 0.28 + valueNoise(x * 4.3, y * 4.3 + drift * 2, seed + 2) * 0.1;
  if (p.level > 0) {
    // Rings: a travelling wave from the source that fades with distance.
    const dx = (u - p.source.x) * aspect;
    const dy = v - p.source.y;
    const r = Math.sqrt(dx * dx + dy * dy);
    h += p.level * 0.16 * Math.sin(r * 34 - p.t * 5.5) * Math.exp(-r * 2.2);
  }
  return h;
}

export type Segment = [number, number, number, number];

/**
 * Marching squares over a grid of samples (`cols + 1` by `rows + 1`, row-major): the segments
 * where the field crosses `threshold`, in grid units. Saddles are split the same way always.
 */
export function contour(samples: Float32Array, cols: number, rows: number, threshold: number): Segment[] {
  const out: Segment[] = [];
  const w = cols + 1;
  const lerp = (a: number, b: number) => (threshold - a) / (b - a);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = samples[j * w + i]!; // top left
      const b = samples[j * w + i + 1]!; // top right
      const c = samples[(j + 1) * w + i + 1]!; // bottom right
      const d = samples[(j + 1) * w + i]!; // bottom left
      const k = (a > threshold ? 8 : 0) | (b > threshold ? 4 : 0) | (c > threshold ? 2 : 0) | (d > threshold ? 1 : 0);
      if (k === 0 || k === 15) continue;
      const top: [number, number] = [i + lerp(a, b), j];
      const right: [number, number] = [i + 1, j + lerp(b, c)];
      const bottom: [number, number] = [i + lerp(d, c), j + 1];
      const left: [number, number] = [i, j + lerp(a, d)];
      const seg = (p: [number, number], q: [number, number]) => out.push([p[0], p[1], q[0], q[1]]);
      switch (k) {
        case 1: case 14: seg(left, bottom); break;
        case 2: case 13: seg(bottom, right); break;
        case 3: case 12: seg(left, right); break;
        case 4: case 11: seg(top, right); break;
        case 5: seg(left, top); seg(bottom, right); break;
        case 6: case 9: seg(top, bottom); break;
        case 7: case 8: seg(left, top); break;
        case 10: seg(top, right); seg(left, bottom); break;
      }
    }
  }
  return out;
}

export interface PaintOptions extends FieldParams {
  width: number;
  height: number;
  /** Grid cell size in CSS pixels: smaller is finer and slower. */
  cell: number;
  /** How many contour levels. */
  levels: number;
  /** Overall strength, 0..1. */
  intensity: number;
}

/** Draws one frame: dim contours, and one bright level that sweeps upward over time. */
export function paint(ctx: CanvasRenderingContext2D, o: PaintOptions): void {
  const cols = Math.max(2, Math.ceil(o.width / o.cell));
  const rows = Math.max(2, Math.ceil(o.height / o.cell));
  const aspect = o.width / o.height;
  const samples = new Float32Array((cols + 1) * (rows + 1));
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) samples[j * (cols + 1) + i] = height(i / cols, j / rows, aspect, o);
  }
  ctx.clearRect(0, 0, o.width, o.height);
  const sx = o.width / cols;
  const sy = o.height / rows;
  const bright = (o.t * 0.06) % 1; // the highlighted level drifts through the stack
  for (let l = 0; l < o.levels; l++) {
    const f = (l + 0.5) / o.levels;
    const threshold = 0.18 + f * 0.7;
    const near = 1 - Math.min(1, Math.abs(f - bright) * o.levels * 0.5);
    const glow = Math.max(near, o.level * 0.6);
    const alpha = o.intensity * (0.16 + 0.5 * glow);
    ctx.strokeStyle = glow > 0.5 ? `rgba(0, 229, 255, ${alpha})` : `rgba(64, 160, 190, ${alpha})`;
    ctx.lineWidth = glow > 0.5 ? 1.1 : 0.8;
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of contour(samples, cols, rows, threshold)) {
      ctx.moveTo(x1 * sx, y1 * sy);
      ctx.lineTo(x2 * sx, y2 * sy);
    }
    ctx.stroke();
  }
}
