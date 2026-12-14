// A two-ended link over the simulated channel, for tests and benchmarks: a SenderLink and a
// ReceiverLink joined by a loopback pair on a VirtualClock, with a seeded random source so
// every run can be replayed from its seed.

import { DICT_ID, DICT_SHA256, type Frame, decodeFrame, encodeFrame, hash4FromHex, minify, splitStatements } from "@cicada/protocol";
import { type Impairment, NO_IMPAIRMENT, type Transport, VirtualClock, createLoopbackPair } from "@cicada/transport";
import { ReceiverProgram } from "./program";
import { ReceiverLink } from "./receiver";
import { type OutStatement, SenderLink } from "./sender";
import type { LinkTiming } from "./timing";

/** Deterministic PRNG (mulberry32): the same seed gives the same run. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const TEST_IDENTITY = { libHash: new Uint8Array([0xc1, 0xca, 0xda, 0x01]), dictId: DICT_ID, dictHash: hash4FromHex(DICT_SHA256) };

/** A program as the sender pushes it: one minified statement per entry. */
export function statementsOf(program: string): OutStatement[] {
  return splitStatements(program).map((s) => ({ name: s.name, text: minify(s.text) }));
}

/** Drops, or delivers twice, frames heard by one side (tests aim at specific frames). */
export class FilterTransport implements Transport {
  drop: (f: Frame) => boolean = () => false;
  twice: (f: Frame) => boolean = () => false;
  constructor(private readonly inner: Transport) {}
  get name() {
    return this.inner.name;
  }
  get mtu() {
    return this.inner.mtu;
  }
  start() {
    return this.inner.start();
  }
  send(b: Uint8Array) {
    return this.inner.send(b);
  }
  private listeners: Array<(b: Uint8Array) => void> = [];
  /** Delivers a frame as if it had been heard, without it being sent. */
  inject(f: Frame) {
    const b = encodeFrame(f, this.inner.mtu);
    for (const cb of this.listeners) cb(b);
  }
  onFrame(cb: (b: Uint8Array) => void) {
    this.listeners.push(cb);
    return this.inner.onFrame((b) => {
      const f = decodeFrame(b, this.inner.mtu);
      if (f && this.drop(f)) return;
      cb(b);
      if (f && this.twice(f)) cb(b);
    });
  }
  onBusyChange(cb: (busy: boolean) => void) {
    return this.inner.onBusyChange(cb);
  }
  stop() {
    this.inner.stop();
  }
}

export interface HarnessOptions {
  seed?: number;
  mtu?: number;
  impairment?: Impairment;
  timing?: Partial<LinkTiming>;
  receiverIdentity?: typeof TEST_IDENTITY;
}

export function createHarness(opts: HarnessOptions = {}) {
  const clock = new VirtualClock();
  const random = seeded(opts.seed ?? 1);
  const pair = createLoopbackPair({ clock, mtu: opts.mtu ?? 120, impairment: { ...(opts.impairment ?? NO_IMPAIRMENT) }, random });
  const toSender = new FilterTransport(pair.a);
  const toReceiver = new FilterTransport(pair.b);
  const sender = new SenderLink({ transport: toSender, hello: { ...TEST_IDENTITY, protocolId: 1 }, clock, random, ...(opts.timing ? { timing: opts.timing } : {}) });
  const receiver = new ReceiverLink({
    transport: toReceiver,
    identity: opts.receiverIdentity ?? TEST_IDENTITY,
    address: 1,
    nonce: new Uint8Array([1, 2, 3, 4]),
    clock,
    random,
    ...(opts.timing ? { timing: opts.timing } : {}),
  });
  const program = new ReceiverProgram();
  const statementCounts = new Map<string, number>();
  const completions: Array<{ msgId: number; missing: number[] | null; rounds: number; at: number }> = [];
  receiver.events.on("statement", (e) => {
    const k = `${e.msgId}:${e.seq}`;
    statementCounts.set(k, (statementCounts.get(k) ?? 0) + 1);
    program.statement(e.msgId, e.seq, e.text, e.patch);
  });
  receiver.events.on("complete", (e) => {
    program.complete(e.msgId);
    completions.push({ msgId: e.msgId, missing: e.missing, rounds: e.rounds, at: clock.now() });
  });
  receiver.events.on("session", (e) => {
    if (e.reset) program.reset();
  });

  return {
    clock,
    impairer: pair.impairer,
    sender,
    receiver,
    program,
    toSender,
    toReceiver,
    statementCounts,
    completions,
    async start() {
      await receiver.start();
      await sender.start();
    },
    /** Runs simulated time until `stop()` is true or `limitMs` more milliseconds pass. */
    run(limitMs: number, stop: () => boolean = () => false) {
      return clock.runUntil(clock.now() + limitMs, stop);
    },
    /** Sends a message and runs until the receiver completes it, then lets replies settle. */
    async deliver(statements: OutStatement[], patch: boolean, limitMs = 600_000) {
      const { msgId } = sender.send(statements, { patch });
      const done = () => completions.some((c) => c.msgId === msgId);
      await clock.runUntil(clock.now() + limitMs, done);
      await clock.runUntil(clock.now() + 10_000);
      return completions.find((c) => c.msgId === msgId) ?? null;
    },
    stop() {
      sender.stop();
      receiver.stop();
    },
  };
}
