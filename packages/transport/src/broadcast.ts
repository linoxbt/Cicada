// Two browser tabs on one machine, linked by a BroadcastChannel (SPEC §15, for development).
// Each frame is posted after its simulated air time, and both tabs are told when the channel
// is busy, so the receiver's idle rules work as they will over audio. Frames pass through
// the receiving tab's impairer, so the loss sliders apply here too (Gate B).

import { type Clock, type TimerHandle, realClock, sleep } from "./clock";
import { Impairer, type Impairment, NO_IMPAIRMENT } from "./impair";
import { AUDIBLE_FAST_AIRTIME, type Airtime, Listeners, type Transport, airtimeMs } from "./transport";

/** How long past the longest frame's airtime another tab's busy flag is trusted without a "not busy". */
export const BUSY_MARGIN_MS = 2000;

type Message = { kind: "frame"; bytes: Uint8Array } | { kind: "busy"; busy: boolean };

export interface BroadcastOptions {
  channel?: string;
  mtu?: number;
  airtime?: Airtime;
  clock?: Clock;
  impairment?: Impairment;
  random?: () => number;
}

export class BroadcastChannelTransport implements Transport {
  readonly name = "broadcast";
  readonly mtu: number;
  readonly impairer: Impairer;
  private readonly frames = new Listeners<Uint8Array>();
  private readonly busy = new Listeners<boolean>();
  private channel: BroadcastChannel | null = null;
  private busyTimer: TimerHandle | null = null;
  private chain: Promise<void> = Promise.resolve();
  private readonly clock: Clock;

  constructor(private readonly opts: BroadcastOptions = {}) {
    this.mtu = opts.mtu ?? 140;
    this.clock = opts.clock ?? realClock;
    this.impairer = new Impairer(this.clock, { ...(opts.impairment ?? NO_IMPAIRMENT) }, opts.random ?? Math.random);
  }

  async start(): Promise<void> {
    if (this.channel) return;
    this.channel = new BroadcastChannel(this.opts.channel ?? "cicada");
    this.channel.onmessage = (ev: { data: Message }) => {
      const m = ev.data;
      if (m.kind === "busy") this.remoteBusy(m.busy);
      else if (m.kind === "frame") this.impairer.apply(new Uint8Array(m.bytes), (f) => this.frames.emit(f));
    };
  }

  send(frame: Uint8Array): Promise<void> {
    if (frame.length > this.mtu) return Promise.reject(new Error(`frame of ${frame.length} bytes exceeds mtu ${this.mtu}`));
    const copy = frame.slice();
    const p = this.chain.then(async () => {
      const ch = this.channel;
      if (!ch) throw new Error("transport not started");
      ch.postMessage({ kind: "busy", busy: true } satisfies Message);
      this.busy.emit(true);
      try {
        await sleep(this.clock, airtimeMs(copy.length, this.opts.airtime ?? AUDIBLE_FAST_AIRTIME));
        if (this.channel !== ch) throw new Error("transport stopped");
        ch.postMessage({ kind: "frame", bytes: copy } satisfies Message);
      } finally {
        // Always clear busy, or a stop mid-send leaves the other tab waiting for quiet forever.
        if (this.channel === ch) ch.postMessage({ kind: "busy", busy: false } satisfies Message);
        this.busy.emit(false);
      }
    });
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
    try {
      this.channel?.postMessage({ kind: "busy", busy: false } satisfies Message);
    } catch {
      /* already closed */
    }
    this.channel?.close();
    this.channel = null;
    if (this.busyTimer !== null) this.clock.clearTimeout(this.busyTimer);
    this.busyTimer = null;
  }

  /**
   * The other tab's busy flag. A tab closed mid-send never says "not busy", so busy ends by
   * itself after the longest frame's airtime and a margin (audit A6).
   */
  private remoteBusy(busy: boolean): void {
    if (this.busyTimer !== null) this.clock.clearTimeout(this.busyTimer);
    this.busyTimer = null;
    if (busy) {
      const maxMs = airtimeMs(this.mtu, this.opts.airtime ?? AUDIBLE_FAST_AIRTIME) + BUSY_MARGIN_MS;
      this.busyTimer = this.clock.setTimeout(() => {
        this.busyTimer = null;
        this.busy.emit(false);
      }, maxMs);
    }
    this.busy.emit(busy);
  }
}
