// A18: a laptop and several phones on one simulated channel, for tests and benchmarks. Like
// the two-ended harness, but every phone has its own address, program and completions.

import type { Hash4 } from "@cicada/protocol";
import { type Impairment, NO_IMPAIRMENT, VirtualClock, createLoopbackGroup } from "@cicada/transport";
import { FilterTransport, TEST_IDENTITY, seeded } from "./harness";
import { ReceiverProgram } from "./program";
import { ReceiverLink } from "./receiver";
import { type OutStatement, SenderLink } from "./sender";
import type { LinkTiming } from "./timing";

export interface RoomOptions {
  phones: number;
  seed?: number;
  mtu?: number;
  impairment?: Impairment;
  timing?: Partial<LinkTiming>;
  /** Each phone's address; defaults to 10, 20, 30, ... */
  addresses?: number[];
  nonces?: Hash4[];
  /** Per phone, what its build can decode (a different libHash: a phone on another build). */
  identities?: Array<Partial<typeof TEST_IDENTITY> | undefined>;
}

export interface RoomPhone {
  receiver: ReceiverLink;
  transport: FilterTransport;
  program: ReceiverProgram;
  completions: Array<{ msgId: number; missing: number[] | null; rounds: number; at: number }>;
  statementCounts: Map<string, number>;
}

export function createRoom(opts: RoomOptions) {
  const clock = new VirtualClock();
  const random = seeded(opts.seed ?? 1);
  const group = createLoopbackGroup(opts.phones + 1, { clock, mtu: opts.mtu ?? 120, impairment: { ...(opts.impairment ?? NO_IMPAIRMENT) }, random });
  const timing = opts.timing ? { timing: opts.timing } : {};
  const laptop = new FilterTransport(group.endpoints[0]!);
  const sender = new SenderLink({ transport: laptop, hello: { ...TEST_IDENTITY, protocolId: 1 }, clock, random, ...timing });
  const phones: RoomPhone[] = group.endpoints.slice(1).map((ep, i) => {
    const transport = new FilterTransport(ep);
    const receiver = new ReceiverLink({
      transport,
      identity: { ...TEST_IDENTITY, ...opts.identities?.[i] },
      address: opts.addresses?.[i] ?? 10 * (i + 1),
      nonce: opts.nonces?.[i] ?? new Uint8Array([i + 1, 0xaa, 0xbb, 0xcc]),
      clock,
      random,
      ...timing,
    });
    const program = new ReceiverProgram();
    const completions: RoomPhone["completions"] = [];
    const statementCounts = new Map<string, number>();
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
    return { receiver, transport, program, completions, statementCounts };
  });
  const acks = new Map<number, Set<number>>();
  sender.events.on("acked", (e) => {
    if (!acks.has(e.msgId)) acks.set(e.msgId, new Set());
    acks.get(e.msgId)!.add(e.peer);
  });

  return {
    clock,
    impairer: group.impairer,
    sender,
    laptop,
    phones,
    /** Phones that ACKed each message. */
    acks,
    async start(which: number[] = phones.map((_, i) => i)) {
      for (const i of which) await phones[i]!.receiver.start();
      await sender.start();
    },
    run(limitMs: number, stop: () => boolean = () => false) {
      return clock.runUntil(clock.now() + limitMs, stop);
    },
    /** Sends a message and runs until every phone in `waitFor` completed it, then lets replies settle. */
    async deliver(statements: OutStatement[], o: { patch: boolean; to?: number; waitFor?: number[]; limitMs?: number }) {
      const { msgId } = sender.send(statements, { patch: o.patch, ...(o.to !== undefined ? { to: o.to } : {}) });
      const waitFor = o.waitFor ?? phones.map((_, i) => i);
      const done = () => waitFor.every((i) => phones[i]!.completions.some((c) => c.msgId === msgId));
      await clock.runUntil(clock.now() + (o.limitMs ?? 900_000), done);
      await clock.runUntil(clock.now() + 20_000);
      return msgId;
    },
    stop() {
      sender.stop();
      for (const p of phones) p.receiver.stop();
    },
  };
}
