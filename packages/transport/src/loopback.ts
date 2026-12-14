// An in-memory link between two endpoints that behaves like one shared audio channel
// (SPEC §11, M12): each frame occupies the channel for its air time, both sides see it as
// busy, frames that overlap collide and are lost, each side hears its own echo, and the
// other side's copy passes through the impairer (loss, reorder, duplication).

import { type Clock, realClock, sleep } from "./clock";
import { Impairer, type Impairment, NO_IMPAIRMENT } from "./impair";
import { AUDIBLE_FAST_AIRTIME, type Airtime, Listeners, type Transport, airtimeMs } from "./transport";

export interface LoopbackOptions {
  clock?: Clock;
  mtu?: number;
  airtime?: Airtime;
  impairment?: Impairment;
  random?: () => number;
  /** Overlapping transmissions destroy each other, as on a real half-duplex channel. */
  collisions?: boolean;
  /** Each side hears its own frames, as a microphone next to a speaker does. */
  echo?: boolean;
}

interface Transmission {
  from: LoopbackEndpoint;
  corrupted: boolean;
}

class Medium {
  readonly active = new Set<Transmission>();
  readonly endpoints: LoopbackEndpoint[] = [];
  constructor(
    readonly clock: Clock,
    readonly airtime: Airtime,
    readonly impairer: Impairer,
    readonly collisions: boolean,
    readonly echo: boolean,
  ) {}

  async transmit(from: LoopbackEndpoint, frame: Uint8Array): Promise<void> {
    const tx: Transmission = { from, corrupted: false };
    if (this.collisions && this.active.size > 0) {
      tx.corrupted = true;
      for (const other of this.active) other.corrupted = true;
    }
    const wasIdle = this.active.size === 0;
    this.active.add(tx);
    if (wasIdle) for (const e of this.endpoints) e.busy.emit(true);
    await sleep(this.clock, airtimeMs(frame.length, this.airtime));
    this.active.delete(tx);
    if (this.active.size === 0) for (const e of this.endpoints) e.busy.emit(false);
    if (tx.corrupted) {
      this.impairer.stats.lost++;
      return;
    }
    for (const e of this.endpoints) {
      if (e === from) {
        if (this.echo) e.deliver(frame.slice());
      } else {
        this.impairer.apply(frame, (f) => e.deliver(f));
      }
    }
  }
}

export class LoopbackEndpoint implements Transport {
  readonly name = "loopback";
  readonly frames = new Listeners<Uint8Array>();
  readonly busy = new Listeners<boolean>();
  private chain: Promise<void> = Promise.resolve();
  private running = true;

  constructor(
    private readonly medium: Medium,
    readonly mtu: number,
  ) {}

  async start(): Promise<void> {
    this.running = true;
  }

  send(frame: Uint8Array): Promise<void> {
    if (frame.length > this.mtu) return Promise.reject(new Error(`frame of ${frame.length} bytes exceeds mtu ${this.mtu}`));
    if (!this.running) return Promise.reject(new Error("transport stopped"));
    const copy = frame.slice();
    const p = this.chain.then(() => this.medium.transmit(this, copy));
    this.chain = p.catch(() => {});
    return p;
  }

  onFrame(cb: (frame: Uint8Array) => void): () => void {
    return this.frames.add(cb);
  }

  onBusyChange(cb: (busy: boolean) => void): () => void {
    return this.busy.add(cb);
  }

  stop(): void {
    this.running = false;
  }

  /** @internal */
  deliver(frame: Uint8Array): void {
    if (this.running) this.frames.emit(frame);
  }
}

export interface LoopbackPair {
  a: LoopbackEndpoint;
  b: LoopbackEndpoint;
  /** Live impairment settings and counters; change `impairer.settings` to move the sliders. */
  impairer: Impairer;
}

export function createLoopbackPair(opts: LoopbackOptions = {}): LoopbackPair {
  const clock = opts.clock ?? realClock;
  const impairer = new Impairer(clock, { ...(opts.impairment ?? NO_IMPAIRMENT) }, opts.random ?? Math.random);
  const medium = new Medium(clock, opts.airtime ?? AUDIBLE_FAST_AIRTIME, impairer, opts.collisions ?? true, opts.echo ?? true);
  const mtu = opts.mtu ?? 140;
  const a = new LoopbackEndpoint(medium, mtu);
  const b = new LoopbackEndpoint(medium, mtu);
  medium.endpoints.push(a, b);
  return { a, b, impairer };
}

/**
 * A18: one laptop and several phones on the same simulated air. Every endpoint hears every
 * other one (each through its own draw of the impairer), and any two overlapping frames
 * collide, whoever sent them.
 */
export function createLoopbackGroup(count: number, opts: LoopbackOptions = {}): { endpoints: LoopbackEndpoint[]; impairer: Impairer } {
  const clock = opts.clock ?? realClock;
  const impairer = new Impairer(clock, { ...(opts.impairment ?? NO_IMPAIRMENT) }, opts.random ?? Math.random);
  const medium = new Medium(clock, opts.airtime ?? AUDIBLE_FAST_AIRTIME, impairer, opts.collisions ?? true, opts.echo ?? true);
  const mtu = opts.mtu ?? 140;
  for (let i = 0; i < count; i++) medium.endpoints.push(new LoopbackEndpoint(medium, mtu));
  return { endpoints: [...medium.endpoints], impairer };
}
