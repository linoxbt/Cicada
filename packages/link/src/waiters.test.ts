import { VirtualClock } from "@cicada/transport";
import { describe, expect, it } from "vitest";
import { ChannelWatch } from "./waiters";

describe("ChannelWatch.quiet", () => {
  it("ends when the time is fractional (44.1 kHz capture chunks)", async () => {
    // Regression: now − quietSince fell short of the wait by a rounding error, the next timer
    // landed at the same instant, and the loop spun forever (found by the Gate C simulation
    // with a 44.1 kHz phone). Each case gets a fresh clock and watch.
    // Capture-chunk boundaries at 44.1 kHz (941 samples): each of these went wrong.
    for (const t0 of [(52 * 941) / 44.1, (53 * 941) / 44.1, (58 * 941) / 44.1]) {
      const clock = new VirtualClock();
      const watch = new ChannelWatch(clock);
      await clock.runUntil(t0);
      watch.set(true);
      watch.set(false);
      let done = false;
      void watch.quiet(1500).then(() => (done = true));
      await clock.runUntil(t0 + 1500.000001, () => done);
      expect(done).toBe(true);
      expect(clock.now()).toBeGreaterThanOrEqual(t0 + 1500 - 1e-3);
    }
  });

  it("waits the full time, and reports busy seen meanwhile", async () => {
    const clock = new VirtualClock();
    const watch = new ChannelWatch(clock);
    watch.set(true);
    watch.set(false); // quiet since t = 0
    let result: boolean | null = null;
    void watch.quiet(1500).then((r) => (result = r));
    await clock.advance(1000);
    watch.set(true);
    await clock.advance(500);
    watch.set(false);
    await clock.advance(1499);
    expect(result).toBeNull();
    await clock.advance(2);
    expect(result).toBe(true);
    expect(clock.now()).toBe(3001);
  });
});
