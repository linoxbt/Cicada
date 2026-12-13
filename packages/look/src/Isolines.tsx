// The isoline canvas: contours of a slowly drifting terrain that ring out from the speaker or
// toward the phone while sound is on the air. It fills its positioned parent. It draws at a low
// frame rate, stops while the page is hidden, and draws one still frame under reduced motion.

import { useEffect, useRef } from "react";
import { paint } from "./isolines";

export interface IsolinesProps {
  /** 0..1, the live signal level: rings spread from `source` while it is above zero. */
  level?: number;
  /** Where the sound comes from, as fractions of the width and height. */
  source?: { x: number; y: number };
  /** Overall strength, 0..1. */
  intensity?: number;
  /** Contour levels. */
  levels?: number;
  /** Grid cell in CSS pixels. */
  cell?: number;
  /** Frames per second while animating. */
  fps?: number;
  className?: string;
}

export function Isolines({ level = 0, source = { x: 0.5, y: 0 }, intensity = 1, levels = 9, cell = 12, fps = 20, className }: IsolinesProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  // The latest props, read by the running loop without restarting it.
  const live = useRef({ level, source, intensity, levels, cell });
  live.current = { level, source, intensity, levels, cell };

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t0 = performance.now();
    let raf = 0;
    let last = 0;
    let smoothed = 0;

    const size = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
        el.width = Math.round(w * dpr);
        el.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    };
    const draw = (now: number) => {
      const { w, h } = size();
      if (w < 2 || h < 2) return;
      const p = live.current;
      // Rings swell quickly and settle slowly, like a needle on a meter.
      smoothed += (p.level - smoothed) * (p.level > smoothed ? 0.5 : 0.08);
      paint(ctx, { width: w, height: h, cell: p.cell, levels: p.levels, intensity: p.intensity, t: (now - t0) / 1000, level: smoothed, source: p.source });
    };
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden || now - last < 1000 / fps) return;
      last = now;
      draw(now);
    };

    if (still) {
      draw(t0);
      const onResize = () => draw(performance.now());
      window.addEventListener("resize", onResize);
      return () => window.removeEventListener("resize", onResize);
    }
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [fps]);

  return <canvas ref={canvas} className={`isolines${className ? ` ${className}` : ""}`} aria-hidden />;
}
