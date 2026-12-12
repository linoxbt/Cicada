// Small promise helpers on top of a Clock.

import { type Clock, sleep } from "@cicada/transport";

/** A one-shot wake-up that many loops can wait on; `notify` releases all current waiters. */
export class Signal {
  private waiters: Array<() => void> = [];
  wait(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }
  notify(): void {
    const w = this.waiters;
    this.waiters = [];
    for (const r of w) r();
  }
}

/**
 * Tracks channel activity reported by Transport.onBusyChange, and waits for the channel to be
 * quiet: not busy, and quiet for at least `quietMs`.
 */
export class ChannelWatch {
  busy = false;
  /** Time the channel last went quiet. */
  quietSince = Number.NEGATIVE_INFINITY;
  private change = new Signal();

  constructor(private readonly clock: Clock) {}

  set(busy: boolean): void {
    if (busy === this.busy) return;
    this.busy = busy;
    if (!busy) this.quietSince = this.clock.now();
    this.change.notify();
  }

  /** Resolves on the next busy/idle change. */
  changed(): Promise<void> {
    return this.change.wait();
  }

  quietFor(): number {
    return this.busy ? 0 : this.clock.now() - this.quietSince;
  }

  /** Waits until the channel has been quiet for `quietMs`. Returns whether it was ever busy meanwhile. */
  async quiet(quietMs: number, alive: () => boolean = () => true): Promise<boolean> {
    let sawBusy = false;
    while (alive()) {
      if (this.busy) {
        sawBusy = true;
        await this.changed();
        continue;
      }
      const left = quietMs - this.quietFor();
      if (left <= 0) return sawBusy;
      await Promise.race([sleep(this.clock, left), this.changed()]);
    }
    return sawBusy;
  }
}
