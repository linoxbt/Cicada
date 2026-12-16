// A fixed-window rate limiter in memory: per key, at most `limit` requests a minute. Good enough
// to stop a flood against one instance; it is not a quota system.

export class RateLimiter {
  private windows = new Map<string, { start: number; count: number }>();
  constructor(
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 10_000,
  ) {}

  allow(key: string, limit: number): boolean {
    const t = this.now();
    let w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) {
      this.windows.delete(key);
      w = { start: t, count: 0 };
      this.windows.set(key, w);
      while (this.windows.size > this.maxKeys) this.windows.delete(this.windows.keys().next().value!);
    }
    w.count++;
    return w.count <= limit;
  }
}
