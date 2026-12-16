// Time as a dependency. The link engines and the simulated transports take a Clock, so the
// browser uses real timers while tests run hours of simulated air time in milliseconds.

export type TimerHandle = { readonly id: number };

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle | null | undefined): void;
}

/** The real clock: performance.now() and the global timers. */
export const realClock: Clock = (() => {
  const handles = new Map<number, ReturnType<typeof setTimeout>>();
  let next = 1;
  return {
    now: () => performance.now(),
    setTimeout(fn, ms) {
      const id = next++;
      handles.set(
        id,
        setTimeout(() => {
          handles.delete(id);
          fn();
        }, ms),
      );
      return { id };
    },
    clearTimeout(h) {
      if (!h) return;
      const t = handles.get(h.id);
      if (t !== undefined) clearTimeout(t);
      handles.delete(h.id);
    },
  };
})();

interface Pending {
  id: number;
  at: number;
  order: number;
  fn: () => void;
}

/** More timers than this firing at one simulated instant means a timer loop, not work. */
export const MAX_TIMERS_PER_INSTANT = 100_000;

/**
 * A simulated clock for tests. Timers fire only when `run` or `advance` moves time forward;
 * between timers, pending promise callbacks are allowed to settle, so async code that waits
 * on the clock behaves as it would in real time, deterministically.
 */
export class VirtualClock implements Clock {
  private t = 0;
  private seq = 0;
  private timers = new Map<number, Pending>();

  now(): number {
    return this.t;
  }

  setTimeout(fn: () => void, ms: number): TimerHandle {
    const id = ++this.seq;
    this.timers.set(id, { id, at: this.t + Math.max(0, ms), order: id, fn });
    return { id };
  }

  clearTimeout(h: TimerHandle | null | undefined): void {
    if (h) this.timers.delete(h.id);
  }

  get pending(): number {
    return this.timers.size;
  }

  /** Runs timers in time order until `ms` of simulated time have passed. */
  async advance(ms: number): Promise<void> {
    await this.runUntil(this.t + ms);
  }

  /** Runs timers until none are left, or simulated time reaches `limitMs`. Returns the time. */
  async runUntil(limitMs: number, stop: () => boolean = () => false): Promise<number> {
    let sameInstant = 0;
    for (;;) {
      await settle();
      if (stop()) return this.t;
      const next = this.earliest();
      if (!next || next.at > limitMs) {
        if (Number.isFinite(limitMs)) this.t = Math.max(this.t, limitMs);
        await settle();
        return this.t;
      }
      // A timer that keeps re-arming itself at the same instant would spin here forever and
      // eat all memory (it happened once, with a wait computed a fraction of a ms short).
      // Fail loudly instead (audit A6).
      sameInstant = next.at === this.t ? sameInstant + 1 : 0;
      if (sameInstant > MAX_TIMERS_PER_INSTANT) {
        throw new Error(`VirtualClock: more than ${MAX_TIMERS_PER_INSTANT} timers at t=${this.t} ms; a timer re-arms itself without moving time`);
      }
      this.timers.delete(next.id);
      this.t = next.at;
      next.fn();
    }
  }

  private earliest(): Pending | undefined {
    let best: Pending | undefined;
    for (const p of this.timers.values()) if (!best || p.at < best.at || (p.at === best.at && p.order < best.order)) best = p;
    return best;
  }
}

/** Lets every queued promise callback run (several turns, for chained awaits). */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** Waits `ms` on a clock. */
export function sleep(clock: Clock, ms: number): Promise<void> {
  return new Promise((resolve) => clock.setTimeout(resolve, ms));
}
