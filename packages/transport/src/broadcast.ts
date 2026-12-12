// Two browser tabs on one machine, linked by a BroadcastChannel (SPEC §15, for development).
// Each frame is posted after its simulated air time, and both tabs are told when the channel
// is busy, so the receiver's idle rules work as they will over audio. Frames pass through
// the receiving tab's impairer, so the loss sliders apply here too (Gate B).

import { type Clock, realClock, sleep } from "./clock";
import { Impairer, type Impairment, NO_IMPAIRMENT } from "./impair";
import { AUDIBLE_FAST_AIRTIME, type Airtime, Listeners, type Transport, airtimeMs } from "./transport";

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
    this.channel.onmessage = (ev: MessageEvent<Message>) => {
      const m = ev.data;
      if (m.kind === "busy") this.busy.emit(m.busy);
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
      await sleep(this.clock, airtimeMs(copy.length, this.opts.airtime ?? AUDIBLE_FAST_AIRTIME));
      ch.postMessage({ kind: "frame", bytes: copy } satisfies Message);
      ch.postMessage({ kind: "busy", busy: false } satisfies Message);
      this.busy.emit(false);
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
    this.channel?.close();
    this.channel = null;
  }
}
