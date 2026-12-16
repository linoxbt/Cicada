import { describe, expect, it } from "vitest";
import { BroadcastChannelTransport } from "./broadcast";
import { VirtualClock, realClock, sleep } from "./clock";
import { Impairer } from "./impair";
import { createLoopbackPair } from "./loopback";
import { airtimeMs } from "./transport";

const AIR = { fixedMs: 100, perByteMs: 10 };
const bytes = (...xs: number[]) => new Uint8Array(xs);

/** A deterministic random source cycling through the given values. */
const cycle = (...xs: number[]) => {
  let i = 0;
  return () => xs[i++ % xs.length]!;
};

describe("VirtualClock", () => {
  it("fires timers in time order and lets awaits in between settle", async () => {
    const c = new VirtualClock();
    const log: string[] = [];
    void (async () => {
      await sleep(c, 50);
      log.push(`a@${c.now()}`);
      await sleep(c, 50);
      log.push(`b@${c.now()}`);
    })();
    c.setTimeout(() => log.push(`t@${c.now()}`), 70);
    await c.runUntil(Infinity);
    expect(log).toEqual(["a@50", "t@70", "b@100"]);
  });

  it("stops at a time limit and can be cleared", async () => {
    const c = new VirtualClock();
    let fired = false;
    const h = c.setTimeout(() => (fired = true), 10);
    c.clearTimeout(h);
    c.setTimeout(() => {}, 1000);
    expect(await c.runUntil(500)).toBe(500);
    expect(fired).toBe(false);
    expect(c.pending).toBe(1);
  });

  it("realClock timers fire and clear", async () => {
    let n = 0;
    realClock.setTimeout(() => n++, 1);
    realClock.clearTimeout(realClock.setTimeout(() => n++, 1));
    await new Promise((r) => setTimeout(r, 20));
    expect(n).toBe(1);
  });
});

describe("Impairer", () => {
  it("loses, duplicates and delays frames by the settings", async () => {
    const c = new VirtualClock();
    const got: number[] = [];
    const lossy = new Impairer(c, { loss: 1, reorder: 0, duplicate: 0 }, () => 0.5);
    lossy.apply(bytes(1), (f) => got.push(f[0]!));
    const dup = new Impairer(c, { loss: 0, reorder: 0, duplicate: 1 }, () => 0.5);
    dup.apply(bytes(2), (f) => got.push(f[0]!));
    await c.runUntil(Infinity);
    expect(got).toEqual([2, 2]);
    expect(lossy.stats.lost).toBe(1);
    expect(dup.stats.duplicated).toBe(1);
  });

  it("drops exactly the next n frames on request", () => {
    const got: number[] = [];
    const imp = new Impairer(new VirtualClock(), undefined, () => 0.5);
    imp.dropNext(2);
    for (const n of [1, 2, 3]) imp.apply(bytes(n), (f) => got.push(f[0]!));
    expect(got).toEqual([3]);
  });
});

describe("LoopbackPair", () => {
  it("delivers after the frame's air time, marks the channel busy, and echoes to the sender", async () => {
    const clock = new VirtualClock();
    const { a, b } = createLoopbackPair({ clock, airtime: AIR });
    const atB: Array<[number, number]> = [];
    const atA: number[] = [];
    const busyB: Array<[boolean, number]> = [];
    b.onFrame((f) => atB.push([f[0]!, clock.now()]));
    a.onFrame((f) => atA.push(f[0]!));
    b.onBusyChange((v) => busyB.push([v, clock.now()]));
    let done = -1;
    void a.send(bytes(7, 7, 7)).then(() => (done = clock.now()));
    await clock.runUntil(Infinity);
    expect(atB).toEqual([[7, airtimeMs(3, AIR)]]);
    expect(atA).toEqual([7]);
    expect(busyB).toEqual([[true, 0], [false, 130]]);
    expect(done).toBe(130);
  });

  it("serializes one side's sends", async () => {
    const clock = new VirtualClock();
    const { a, b } = createLoopbackPair({ clock, airtime: AIR, echo: false });
    const times: number[] = [];
    b.onFrame(() => times.push(clock.now()));
    void a.send(bytes(1));
    void a.send(bytes(2));
    await clock.runUntil(Infinity);
    expect(times).toEqual([110, 220]);
  });

  it("destroys both frames when the two sides transmit at once", async () => {
    const clock = new VirtualClock();
    const { a, b, impairer } = createLoopbackPair({ clock, airtime: AIR, echo: false });
    let delivered = 0;
    a.onFrame(() => delivered++);
    b.onFrame(() => delivered++);
    void a.send(bytes(1, 1));
    clock.setTimeout(() => void b.send(bytes(2)), 50);
    await clock.runUntil(Infinity);
    expect(delivered).toBe(0);
    expect(impairer.stats.lost).toBe(2);
  });

  it("applies loss to the other side only, never to the echo", async () => {
    const clock = new VirtualClock();
    const { a, b } = createLoopbackPair({ clock, airtime: AIR, impairment: { loss: 1, reorder: 0, duplicate: 0 }, random: cycle(0) });
    let atA = 0;
    let atB = 0;
    a.onFrame(() => atA++);
    b.onFrame(() => atB++);
    void a.send(bytes(1));
    await clock.runUntil(Infinity);
    expect([atA, atB]).toEqual([1, 0]);
  });

  it("refuses frames over the mtu and sends after stop", async () => {
    const { a } = createLoopbackPair({ mtu: 4 });
    await expect(a.send(new Uint8Array(5))).rejects.toThrow(/mtu/);
    a.stop();
    await expect(a.send(new Uint8Array(1))).rejects.toThrow(/stopped/);
  });
});

describe("BroadcastChannelTransport", () => {
  it("links two instances on one channel, with busy notices", async () => {
    const channel = `cicada-test-${Math.random()}`;
    const airtime = { fixedMs: 5, perByteMs: 0 };
    const tx = new BroadcastChannelTransport({ channel, airtime });
    const rx = new BroadcastChannelTransport({ channel, airtime });
    await tx.start();
    await rx.start();
    const got: number[][] = [];
    const busy: boolean[] = [];
    rx.onFrame((f) => got.push([...f]));
    rx.onBusyChange((v) => busy.push(v));
    await tx.send(bytes(1, 2, 3));
    await new Promise((r) => setTimeout(r, 30));
    expect(got).toEqual([[1, 2, 3]]);
    expect(busy).toEqual([true, false]);
    tx.stop();
    rx.stop();
  });

  it("applies the receiving side's impairment", async () => {
    const channel = `cicada-test-${Math.random()}`;
    const airtime = { fixedMs: 1, perByteMs: 0 };
    const tx = new BroadcastChannelTransport({ channel, airtime });
    const rx = new BroadcastChannelTransport({ channel, airtime, impairment: { loss: 1, reorder: 0, duplicate: 0 } });
    await tx.start();
    await rx.start();
    let n = 0;
    rx.onFrame(() => n++);
    await tx.send(bytes(9));
    await new Promise((r) => setTimeout(r, 20));
    expect(n).toBe(0);
    expect(rx.impairer.stats.lost).toBe(1);
    tx.stop();
    rx.stop();
  });
});

describe("audit A6: clock and broadcast guards", () => {
  it("the virtual clock fails loudly on a timer that re-arms itself at the same instant", async () => {
    const { VirtualClock, MAX_TIMERS_PER_INSTANT } = await import("./clock");
    const clock = new VirtualClock();
    const loop = () => void clock.setTimeout(loop, 0);
    loop();
    await expect(clock.runUntil(1000)).rejects.toThrow(/re-arms itself/);
    expect(MAX_TIMERS_PER_INSTANT).toBeGreaterThan(1000);
  });

  it("another tab's busy ends by itself if that tab never says it stopped", async () => {
    const { VirtualClock } = await import("./clock");
    const { BroadcastChannelTransport, BUSY_MARGIN_MS } = await import("./broadcast");
    const clock = new VirtualClock();
    const a = new BroadcastChannelTransport({ channel: "audit-a6", clock });
    const b = new BroadcastChannelTransport({ channel: "audit-a6", clock });
    await a.start();
    await b.start();
    const states: boolean[] = [];
    b.onBusyChange((x) => states.push(x));
    // Tab A says "busy" and vanishes without a word (closed mid-send).
    const raw = new BroadcastChannel("audit-a6");
    raw.postMessage({ kind: "busy", busy: true });
    await new Promise((r) => setTimeout(r, 30));
    expect(states).toEqual([true]);
    await clock.advance(10_000 + BUSY_MARGIN_MS); // longer than any frame
    expect(states).toEqual([true, false]);
    raw.close();
    a.stop();
    b.stop();
  });
});
