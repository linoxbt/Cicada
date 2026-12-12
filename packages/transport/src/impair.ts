// Simulated impairment for the loopback and BroadcastChannel links (SPEC §15 sliders, M12):
// each delivered frame may be lost, duplicated, or delayed past later frames.

import type { Clock } from "./clock";

export interface Impairment {
  /** Probability 0..1 that a frame is lost. */
  loss: number;
  /** Probability 0..1 that a frame is delayed so later frames overtake it. */
  reorder: number;
  /** Probability 0..1 that a frame is delivered twice. */
  duplicate: number;
}

export const NO_IMPAIRMENT: Impairment = { loss: 0, reorder: 0, duplicate: 0 };

export interface ImpairStats {
  delivered: number;
  lost: number;
  duplicated: number;
  reordered: number;
}

/**
 * Applies the current impairment to each delivery. Settings are read per frame, so sliders
 * take effect at once. `dropNext(n)` loses the next n frames for certain (the console's
 * "Drop next 2 frames" button).
 */
export class Impairer {
  private forced = 0;
  readonly stats: ImpairStats = { delivered: 0, lost: 0, duplicated: 0, reordered: 0 };

  constructor(
    private readonly clock: Clock,
    public settings: Impairment = { ...NO_IMPAIRMENT },
    private readonly random: () => number = Math.random,
    /** Longest extra delay for a reordered frame. */
    public maxReorderMs = 3000,
  ) {}

  dropNext(n: number): void {
    this.forced += Math.max(0, Math.floor(n));
  }

  /** Delivers `frame` through `deliver` zero, one or two times, possibly late. */
  apply(frame: Uint8Array, deliver: (f: Uint8Array) => void): void {
    if (this.forced > 0) {
      this.forced--;
      this.stats.lost++;
      return;
    }
    const s = this.settings;
    if (this.random() < s.loss) {
      this.stats.lost++;
      return;
    }
    const copies = this.random() < s.duplicate ? 2 : 1;
    if (copies === 2) this.stats.duplicated++;
    for (let i = 0; i < copies; i++) {
      const late = this.random() < s.reorder;
      if (late) this.stats.reordered++;
      const delay = late ? 1 + this.random() * this.maxReorderMs : i * 50;
      const copy = frame.slice();
      const go = () => {
        this.stats.delivered++;
        deliver(copy);
      };
      if (delay === 0) go();
      else this.clock.setTimeout(go, delay);
    }
  }
}
