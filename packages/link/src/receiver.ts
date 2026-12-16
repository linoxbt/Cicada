// The receiver's link engine (phone). SPEC §9 Rules, §11 Scheduling, §12, §13, A5.
//
// Inbound: HELLO adopts the session; STMT fragments are reassembled per seq and decoded;
// END starts the completion decision, which is made only when the reply is actually about
// to be transmitted (after the channel has been quiet for 1.5 s), so frames that arrive late
// still count. A message with gaps is NACKed, at most 3 rounds, then completed with what
// arrived. A round counts once the sender answers it: a resent statement it asked for arrives
// (or END, for an empty "resend END" NACK). A NACK that got no answer was lost, and asking
// again does not use up a round, up to 5 unanswered NACKs in a row. A stalled message (no frame for 8 s) asks
// again: an empty NACK when END never came, the bitmap otherwise.
//
// A18, many phones: this phone has an address (1-254) and a nonce. It ignores frames for
// other addresses, signs every frame it sends with its address, and when the laptop says two
// phones share the address (ERROR 0x06 with this nonce), picks another. Replies to a HELLO or
// END sent to every phone wait a random number of reply slots first, so phones do not all
// answer at once.
//
// Outbound: protocol replies (HELLO_ACK, ACK, NACK, ERROR) and return traffic (ACTION,
// RPC_CALL) wait in one queue. Nothing is sent while the channel is busy or has been quiet
// for less than 1.5 s, and return traffic also waits while an inbound message is incomplete
// and less than 8 s old.

import {
  ALL_PHONES,
  type End,
  ErrorCode,
  FRAME_OVERHEAD,
  FragmentBuffer,
  type Frame,
  FrameType,
  type Hash4,
  type Hello,
  type HelloAck,
  RECEIVER_DIR,
  CallIdAllocator,
  MsgIdCounter,
  ReceiverSession,
  decodeA,
  decodeEnd,
  decodeError,
  decodeFrame,
  decodeJson,
  encodeError,
  encodeFrame,
  encodeHelloAck,
  encodeJsonVariants,
  encodeNack,
  fragmentFrames,
  frame,
  hash4Equal,
  hash4Hex,
  maxPayload,
  programHashSync,
  randomAddress,
  randomNonce,
} from "@cicada/protocol";
import { type Clock, type TimerHandle, type Transport, realClock, sleep } from "@cicada/transport";
import { CopyCounter } from "./copies";
import { Emitter } from "./emitter";
import { DEFAULT_TIMING, type LinkTiming } from "./timing";
import { ChannelWatch, Signal } from "./waiters";

export type FrameDirection = "in" | "out";

export interface ReceiverEvents extends Record<string, unknown> {
  /** Every valid frame heard (including our own echo) and every frame sent. */
  /**
   * A frame passed the CRC. `ignored` (inbound only): it was dropped before use, because no
   * session is adopted yet (HELLO not heard) or it belongs to another session.
   */
  frame: { direction: FrameDirection; frame: Frame; bytes: number; at: number; ignored?: "no-session" | "other-session" | "other-peer" };
  /** A frame that failed CRC, version, length, codec or type checks. */
  rejected: { bytes: number; at: number };
  /** HELLO adopted a session. `reset`: it replaced another one ("New session"). */
  session: { session: number; reset: boolean };
  /** A18: this phone moved to another address because a second phone had picked the same one. */
  address: { address: number; previous: number };
  /** A statement was reassembled and decoded. Emitted once per (msgId, seq). */
  statement: { msgId: number; seq: number; text: string; patch: boolean };
  /** Receiving progress; `count` is null until END arrives. */
  progress: { msgId: number; received: number; count: number | null };
  /** A NACK round was sent. */
  nack: { msgId: number; missing: number[]; round: number };
  /**
   * The message is done. `missing` lists statements that never arrived (unknown count: null).
   * `bytes`: every STMT and END frame of it heard, whole (header and CRC included).
   */
  complete: { msgId: number; patch: boolean; missing: number[] | null; rounds: number; bytes: number; ms: number };
  /** Program hash check after a gap-free completion. */
  verified: { msgId: number; ok: boolean };
  /** An ERROR from the sender, or a local protocol problem. */
  error: { code: number; text: string; source: "remote" | "local" };
  /** True while this side is transmitting; `bytes` is the size of the burst. */
  sending: { active: boolean; bytes: number };
  /**
   * The phone used a msgId or call id. Save these with the session: after a reload the
   * phone must not reuse ids the laptop has already answered, or the laptop takes the new
   * tap for a retry of the old one.
   */
  counters: ReturnCounters;
}

/** The last msgId and call id this phone sent, for the next visit. */
export interface ReturnCounters {
  msgId: number;
  callId: number;
}

export interface ReceiverLinkOptions {
  transport: Transport;
  /** What this build can decode, compared with HELLO. */
  identity: Pick<Hello, "libHash" | "dictId" | "dictHash">;
  /** The session saved with the base program (SPEC §12), so a reload needs no new HELLO. */
  persistedSession?: number | null;
  /** A18: this phone's address and nonce, saved across reloads. Random when not given. */
  address?: number;
  nonce?: Hash4;
  /** The counters saved last visit (see the `counters` event); from the start when not given. */
  counters?: ReturnCounters | null;
  clock?: Clock;
  random?: () => number;
  timing?: Partial<LinkTiming>;
}

interface Inbound {
  msgId: number;
  patch: boolean;
  frags: Map<number, FragmentBuffer>;
  statements: Map<number, string>;
  end: End | null;
  /** NACK rounds the sender answered. */
  rounds: number;
  /** What the outstanding NACK asked for: missing seqs, "end", or null when none is out. */
  asked: Set<number> | "end" | null;
  /** NACKs in a row that got no answer. */
  unanswered: number;
  decisionQueued: boolean;
  stall: TimerHandle | null;
  lastFrameAt: number;
  startedAt: number;
  bytes: number;
  done: boolean;
}

interface Outgoing {
  /** 0: protocol replies, sent first. 1: ACTION and RPC_CALL. */
  priority: 0 | 1;
  /** A18: not before this clock time (this phone's reply slot). */
  notBefore?: number;
  /** Called at transmit time; null means there is nothing to send any more. */
  build: () => Frame[] | null;
  /** Called after the frames were transmitted. */
  sent?: () => void;
  key?: string;
}

interface ReturnCall {
  msgId: number;
  /** The payload in both encodings; attempts alternate between them (A16). */
  variants: Frame[][];
  attempts: number;
  retry: TimerHandle | null;
  timeout: TimerHandle | null;
  queued: boolean;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  /** RPC: reassembles the RPC_RESULT. */
  result?: FragmentBuffer;
}

const COMPLETED_MEMORY = 32;

export class ReceiverLink {
  readonly events = new Emitter<ReceiverEvents>();
  private readonly t: LinkTiming;
  private readonly clock: Clock;
  private readonly random: () => number;
  private readonly session: ReceiverSession;
  private readonly channel: ChannelWatch;
  private readonly msgIds: MsgIdCounter;
  private readonly callIds: CallIdAllocator;
  private readonly wake = new Signal();
  private current: Inbound | null = null;
  /**
   * The first frame of another message heard while `current` is unfinished. The sender moves
   * on only when it is done with a message, but one corrupt frame that passes CRC-8 can carry
   * any msgId: the switch waits for a second frame of the new message, then takes both.
   */
  private candidate: Frame | null = null;
  /** Recently completed msgIds; a duplicate END for one is ACKed again. */
  private completed = new Map<number, true>();
  private copies = new CopyCounter();
  private outbox: Outgoing[] = [];
  private calls = new Map<number, ReturnCall>();
  /** The last HELLO_ACK, to answer again from a new address. */
  private lastHelloAck: { session: number; ack: HelloAck } | null = null;
  private running = false;
  private pumping = false;
  private unsubs: Array<() => void> = [];

  constructor(private readonly opts: ReceiverLinkOptions) {
    this.t = { ...DEFAULT_TIMING, ...opts.timing };
    this.clock = opts.clock ?? realClock;
    this.random = opts.random ?? Math.random;
    this.session = new ReceiverSession(opts.identity, opts.persistedSession ?? null, {
      // From the system's random source, not `random`: a seeded test run stays the same run.
      address: opts.address ?? randomAddress(),
      nonce: opts.nonce ?? randomNonce(),
    });
    this.channel = new ChannelWatch(this.clock);
    const saved = opts.counters;
    const valid = (n: unknown, lo: number, hi: number) => typeof n === "number" && Number.isInteger(n) && n >= lo && n <= hi;
    this.msgIds = new MsgIdCounter(saved && valid(saved.msgId, 0, 255) ? saved.msgId : 0);
    this.callIds = new CallIdAllocator(saved && valid(saved.callId, -1, 255) ? saved.callId : -1);
  }

  /** The last msgId and call id sent (save them; see the `counters` event). */
  get counters(): ReturnCounters {
    return { msgId: this.msgIds.current, callId: this.callIds.current };
  }

  /** A18: this phone's address (1-254), to persist and show. */
  get address(): number {
    return this.session.address;
  }

  /** A18: this phone's identity nonce, to persist. */
  get nonce(): Hash4 {
    return this.session.nonce;
  }

  /** The adopted session byte, to persist with the base program. */
  get sessionByte(): number | null {
    return this.session.session;
  }

  /** True while an inbound message is incomplete. */
  get receiving(): boolean {
    return this.current !== null && !this.current.done;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.unsubs.push(
      this.opts.transport.onFrame((b) => this.onBytes(b)),
      this.opts.transport.onBusyChange((busy) => {
        this.channel.set(busy);
        this.wake.notify();
      }),
    );
    await this.opts.transport.start();
  }

  stop(): void {
    this.running = false;
    for (const u of this.unsubs) u();
    this.unsubs = [];
    if (this.current) this.clock.clearTimeout(this.current.stall);
    for (const c of this.calls.values()) this.failCall(c, new Error("link stopped"));
    this.outbox = [];
    this.wake.notify();
    this.opts.transport.stop();
  }

  // -------------------------------------------------------------------------------------
  // Return path (SPEC §13)

  /** Sends an ACTION ({ t, m, c, f }); resolves when the sender ACKs it. */
  sendAction(payload: Record<string, unknown>): Promise<void> {
    return this.sendReturn(FrameType.ACTION, 0, payload).then(() => undefined);
  }

  /** A tool call over the air; resolves with the RPC_RESULT body ({ ok, d } or { ok, e }). */
  call(name: string, args: Record<string, unknown>): Promise<unknown> {
    return this.sendReturn(FrameType.RPC_CALL, this.callIds.next(), { n: name, a: args });
  }

  private sendReturn(type: typeof FrameType.ACTION | typeof FrameType.RPC_CALL, callId: number, body: unknown): Promise<unknown> {
    const session = this.session.session;
    if (session === null) return Promise.reject(new Error("no session yet: waiting for the sender's HELLO"));
    const msgId = this.msgIds.next();
    this.events.emit("counters", this.counters);
    const variants: Frame[][] = [];
    let error: unknown = null;
    for (const enc of encodeJsonVariants(body)) {
      try {
        const frames = fragmentFrames({ dir: RECEIVER_DIR, type, session, msgId, seq: callId, codec: enc.codec, patch: false }, enc.bytes, this.opts.transport.mtu);
        // The second encoding only when it costs no extra frame.
        if (!variants.length || frames.length <= variants[0]!.length) variants.push(frames);
      } catch (err) {
        error ??= err;
      }
    }
    if (!variants.length) return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    return new Promise((resolve, reject) => {
      const call: ReturnCall = { msgId, variants, attempts: 0, retry: null, timeout: null, queued: false, resolve, reject };
      if (type === FrameType.RPC_CALL) {
        call.result = new FragmentBuffer();
        call.timeout = this.clock.setTimeout(() => this.failCall(call, new Error("tool call timed out")), this.t.rpcTimeoutMs);
      }
      this.calls.set(msgId, call);
      this.queueCall(call);
    });
  }

  private queueCall(call: ReturnCall): void {
    if (call.queued) return;
    call.queued = true;
    this.enqueue({
      priority: 1,
      build: () => {
        call.queued = false;
        return this.calls.get(call.msgId) === call ? call.variants[call.attempts % call.variants.length]! : null;
      },
      sent: () => {
        call.attempts++;
        this.clock.clearTimeout(call.retry);
        call.retry = this.clock.setTimeout(() => {
          if (this.calls.get(call.msgId) !== call) return;
          if (call.attempts > this.t.returnRetries) this.failCall(call, new Error("no answer from the sender"));
          else this.queueCall(call);
        }, this.t.returnRetryMs);
      },
    });
  }

  private finishCall(call: ReturnCall, value: unknown): void {
    if (this.calls.get(call.msgId) !== call) return;
    this.calls.delete(call.msgId);
    this.clock.clearTimeout(call.retry);
    this.clock.clearTimeout(call.timeout);
    call.resolve(value);
  }

  private failCall(call: ReturnCall, err: Error): void {
    if (this.calls.get(call.msgId) !== call) return;
    this.calls.delete(call.msgId);
    this.clock.clearTimeout(call.retry);
    this.clock.clearTimeout(call.timeout);
    call.reject(err);
  }

  // -------------------------------------------------------------------------------------
  // Inbound

  private onBytes(bytes: Uint8Array): void {
    if (!this.running) return;
    // Any frame up to the protocol limit: the other side may send larger frames than this side does.
    const f = decodeFrame(bytes);
    const at = this.clock.now();
    if (!f) {
      this.events.emit("rejected", { bytes: bytes.length, at });
      return;
    }
    const before = this.sessionByte;
    const d = this.session.handle(f);
    const ignored = d.kind === "drop" && (d.reason === "no-session" || d.reason === "other-session" || d.reason === "other-peer") ? d.reason : undefined;
    this.events.emit("frame", { direction: "in", frame: f, bytes: bytes.length, at, ...(ignored ? { ignored } : {}) });
    if (d.kind === "drop") return;
    if (d.kind === "hello") {
      if (d.mismatch !== null) {
        this.events.emit("error", { code: d.mismatch, text: "The sender runs a different Cicada version", source: "local" });
      } else {
        if (d.reset) this.resetInbound();
        // The laptop repeats HELLO until it hears back, so most HELLOs confirm the session the
        // phone already holds: only a new one is news.
        if (before !== f.session) this.events.emit("session", { session: f.session, reset: d.reset });
      }
      this.lastHelloAck = { session: f.session, ack: d.ack };
      this.queueOnce("hello-ack", () => [this.helloAckFrame()], this.replySlot(f, d.ack.phones));
      return;
    }
    if (d.kind === "adopted") {
      // The new session's HELLO came before this frame and is now confirmed (see ReceiverSession).
      this.resetInbound();
      this.events.emit("session", { session: f.session, reset: true });
      this.lastHelloAck = { session: f.session, ack: d.ack };
      this.queueOnce("hello-ack", () => [this.helloAckFrame()], this.replySlot(f, d.ack.phones));
    }
    switch (f.type) {
      case FrameType.STMT:
      case FrameType.END:
        this.onMessageFrame(f);
        return;
      case FrameType.ACK:
        this.onAck(f);
        return;
      case FrameType.RPC_RESULT:
        this.onRpcResult(f);
        return;
      case FrameType.ERROR: {
        const e = decodeError(f.payload);
        if (!e) return;
        if (e.code === ErrorCode.ADDRESS_TAKEN) {
          if (e.text === hash4Hex(this.session.nonce)) this.moveAddress();
          return; // the other phone on this address is the one that stays
        }
        this.events.emit("error", { ...e, source: "remote" });
        return;
      }
      default:
        return; // HELLO_ACK, NACK, ACTION, RPC_CALL travel the other way
    }
  }

  /** A18: another phone holds this address. Pick a new one and say hello again from it. */
  private moveAddress(): void {
    const previous = this.session.address;
    this.session.address = randomAddress(previous, this.random);
    this.events.emit("address", { address: this.session.address, previous });
    if (this.lastHelloAck) this.queueOnce("hello-ack", () => [this.helloAckFrame()]);
  }

  private helloAckFrame(): Frame {
    const h = this.lastHelloAck!;
    return frame({ dir: RECEIVER_DIR, type: FrameType.HELLO_ACK, session: h.session, msgId: 0, payload: encodeHelloAck({ ...h.ack, nonce: this.session.nonce }) });
  }

  /**
   * A18: when a frame to every phone asks `phones` phones to answer, this phone's reply waits
   * a random whole number of reply slots. One phone: no wait (and no random draw).
   */
  private replySlot(f: Frame, phones: number): number | undefined {
    if (f.peer !== ALL_PHONES || phones <= 1) return undefined;
    return this.clock.now() + Math.floor(this.random() * phones) * this.t.replySlotMs;
  }

  private onAck(f: Frame): void {
    const call = this.calls.get(f.msgId);
    // ACK confirms an ACTION. RPC_CALL is confirmed by its RPC_RESULT, not by ACK.
    if (call && !call.result) this.finishCall(call, undefined);
  }

  private onRpcResult(f: Frame): void {
    const call = this.calls.get(f.msgId);
    if (!call?.result || f.seq !== call.variants[0]![0]!.seq) return;
    const done = call.result.add(f);
    if (!done) return;
    const body = decodeJson(done.bytes, done.codec);
    if (body === undefined) {
      call.result = new FragmentBuffer(); // corrupt: let a retry fetch it again
      this.events.emit("error", { code: 0, text: "RPC_RESULT could not be decoded", source: "local" });
      return;
    }
    this.finishCall(call, body);
  }

  private onMessageFrame(f: Frame): void {
    if (this.completed.has(f.msgId)) {
      // A late or repeated frame of a finished message. A repeated END means our ACK was lost.
      if (f.type === FrameType.END) this.queueOnce(`ack:${f.msgId}`, () => [this.ackFrame(f.msgId)], this.replySlot(f, decodeEnd(f.payload)?.phones ?? 1));
      return;
    }
    let m = this.current;
    if (m && m.msgId !== f.msgId) {
      if (!m.done) {
        if (this.candidate?.msgId !== f.msgId) {
          this.candidate = f;
          return;
        }
        // Two frames of the new message: the sender moved on. Keep what arrived of the old one.
        this.complete(m);
      }
      m = null;
    }
    const held = this.candidate;
    this.candidate = null;
    if (held && held.msgId === f.msgId && held !== f) {
      this.onMessageFrame(held);
      m = this.current?.msgId === f.msgId ? this.current : null;
    }
    if (!m) m = this.current = this.newInbound(f.msgId);
    m.lastFrameAt = this.clock.now();
    m.bytes += f.payload.length + FRAME_OVERHEAD; // whole frames, as the laptop's "on air" figure counts them
    if (m.asked !== null && (m.asked === "end" ? f.type === FrameType.END : f.type === FrameType.STMT && m.asked.has(f.seq))) {
      m.asked = null;
      m.unanswered = 0;
      m.rounds++;
    }
    if (f.patch) m.patch = true;

    if (f.type === FrameType.END) {
      const end = decodeEnd(f.payload);
      if (!end) return;
      m.end = end;
      if (end.mode === 1) m.patch = true;
      this.events.emit("progress", { msgId: m.msgId, received: m.statements.size, count: end.count });
      this.queueDecision(m, this.replySlot(f, end.phones));
    } else {
      this.onStatementFrame(m, f);
    }
    this.armStall(m);
  }

  private onStatementFrame(m: Inbound, f: Frame): void {
    if (m.statements.has(f.seq)) return;
    if (m.end && f.seq >= m.end.count) return;
    let buf = m.frags.get(f.seq);
    if (!buf) m.frags.set(f.seq, (buf = new FragmentBuffer()));
    const done = buf.add(f);
    if (!done) return;
    const text = decodeA(done.bytes, done.codec);
    if (text === null) {
      m.frags.delete(f.seq); // corrupt despite the CRC: forget it so a resend can replace it
      this.events.emit("error", { code: 0, text: `statement ${f.seq} could not be decoded`, source: "local" });
      return;
    }
    m.statements.set(f.seq, text);
    this.events.emit("statement", { msgId: m.msgId, seq: f.seq, text, patch: m.patch || done.patch });
    this.events.emit("progress", { msgId: m.msgId, received: m.statements.size, count: m.end?.count ?? null });
  }

  private newInbound(msgId: number): Inbound {
    const now = this.clock.now();
    return {
      msgId,
      patch: false,
      frags: new Map(),
      statements: new Map(),
      end: null,
      rounds: 0,
      asked: null,
      unanswered: 0,
      decisionQueued: false,
      stall: null,
      lastFrameAt: now,
      startedAt: now,
      bytes: 0,
      done: false,
    };
  }

  /**
   * The statements known to be missing. Without END the count is unknown, but a gap below the
   * highest statement heard is certain: asking for those now saves a round when END is lost too
   * (in a room that swallows END, the phone otherwise asked only for END, again and again).
   */
  private missing(m: Inbound): number[] {
    const out: number[] = [];
    const heard = [...m.statements.keys(), ...m.frags.keys()];
    const upTo = m.end ? m.end.count : heard.length ? Math.max(...heard) : 0;
    for (let i = 0; i < upTo; i++) if (!m.statements.has(i)) out.push(i);
    return out;
  }

  /** Queues the ACK/NACK decision; it is made when the reply is about to be transmitted. */
  private queueDecision(m: Inbound, notBefore?: number): void {
    if (m.done || m.decisionQueued) return;
    m.decisionQueued = true;
    this.enqueue({ priority: 0, build: () => this.decide(m), ...(notBefore !== undefined ? { notBefore } : {}) });
  }

  private decide(m: Inbound): Frame[] | null {
    m.decisionQueued = false;
    if (m.done || this.current !== m) return null;
    const missing = this.missing(m);
    if (m.end && missing.length === 0) {
      this.complete(m);
      return [this.ackFrame(m.msgId)];
    }
    if (this.exhausted(m)) {
      this.complete(m);
      return null;
    }
    // Without END the count is unknown: the bitmap holds the known gaps, and an empty one asks
    // for END again. The laptop's resend round always ends with END.
    return this.nack(m, missing);
  }

  /** No more asking: 3 answered rounds, or 5 NACKs in a row went unanswered. */
  private exhausted(m: Inbound): boolean {
    return m.rounds >= this.t.maxNackRounds || m.unanswered >= this.t.maxUnansweredNacks;
  }

  private nack(m: Inbound, missing: number[]): Frame[] {
    if (m.asked !== null) m.unanswered++;
    m.asked = missing.length ? new Set(missing) : "end";
    this.events.emit("nack", { msgId: m.msgId, missing, round: m.rounds + 1 });
    this.armStall(m);
    const count = m.end?.count ?? (missing.length ? missing[missing.length - 1]! + 1 : 0);
    return [
      frame({
        dir: RECEIVER_DIR,
        type: FrameType.NACK,
        session: this.session.session!,
        msgId: m.msgId,
        payload: encodeNack(missing, count),
      }),
    ];
  }

  private armStall(m: Inbound): void {
    if (m.done) return;
    this.clock.clearTimeout(m.stall);
    m.stall = this.clock.setTimeout(() => {
      m.stall = null;
      if (m.done || this.current !== m || !this.running) return;
      if (this.exhausted(m) && !m.decisionQueued) {
        this.complete(m);
        return;
      }
      this.queueDecision(m);
    }, this.t.stallMs);
  }

  private complete(m: Inbound): void {
    if (m.done) return;
    m.done = true;
    this.clock.clearTimeout(m.stall);
    m.stall = null;
    this.completed.set(m.msgId, true);
    if (this.completed.size > COMPLETED_MEMORY) this.completed.delete(this.completed.keys().next().value!);
    const missing = m.end ? this.missing(m) : null;
    this.events.emit("complete", {
      msgId: m.msgId,
      patch: m.patch,
      missing,
      rounds: m.rounds,
      bytes: m.bytes,
      ms: this.clock.now() - m.startedAt,
    });
    if (m.end && missing && missing.length === 0) {
      const texts = [...m.statements.entries()].sort(([a], [b]) => a - b).map(([, s]) => s);
      const ok = hash4Equal(programHashSync(texts), m.end.programHash);
      this.events.emit("verified", { msgId: m.msgId, ok });
      if (!ok) {
        const text = "program hash mismatch";
        this.events.emit("error", { code: ErrorCode.PROGRAM_HASH_MISMATCH, text, source: "local" });
        this.enqueue({ priority: 0, build: () => [this.errorFrame(m.msgId, ErrorCode.PROGRAM_HASH_MISMATCH, text)] });
      }
    }
  }

  private resetInbound(): void {
    if (this.current) this.clock.clearTimeout(this.current.stall);
    this.current = null;
    this.candidate = null;
    this.completed.clear();
    this.outbox = this.outbox.filter((o) => o.key === "hello-ack");
    for (const c of this.calls.values()) this.failCall(c, new Error("new session"));
  }

  private ackFrame(msgId: number): Frame {
    return frame({ dir: RECEIVER_DIR, type: FrameType.ACK, session: this.session.session!, msgId });
  }

  private errorFrame(msgId: number, code: number, text: string): Frame {
    const payload = encodeError({ code, text }, maxPayload(this.opts.transport.mtu));
    return frame({ dir: RECEIVER_DIR, type: FrameType.ERROR, session: this.session.session!, msgId, payload });
  }

  // -------------------------------------------------------------------------------------
  // Outbound queue and scheduling (SPEC §11)

  private queueOnce(key: string, build: () => Frame[] | null, notBefore?: number): void {
    if (this.outbox.some((o) => o.key === key)) return;
    this.enqueue({ priority: 0, key, build, ...(notBefore !== undefined ? { notBefore } : {}) });
  }

  private enqueue(o: Outgoing): void {
    this.outbox.push(o);
    this.wake.notify();
    void this.pump();
  }

  /** True while an inbound message is incomplete and its last frame is less than 8 s old. */
  private inboundActive(): boolean {
    const m = this.current;
    return !!m && !m.done && this.clock.now() - m.lastFrameAt < this.t.stallMs;
  }

  /**
   * SPEC §11: the receiver never transmits while a message is incomplete and less than 8 s
   * old. Replies about that message are the exception once its END has arrived (they are
   * what completes it); everything else, return traffic included, waits.
   */
  private takeReady(): Outgoing[] {
    if (this.inboundActive() && !this.current!.end) return [];
    const now = this.clock.now();
    const due = (o: Outgoing) => (o.notBefore ?? 0) <= now;
    const replies = this.outbox.filter((o) => o.priority === 0 && due(o));
    if (replies.length) {
      this.outbox = this.outbox.filter((o) => !replies.includes(o));
      return replies;
    }
    // A reply still waiting for its slot goes before return traffic, as replies always do.
    if (this.outbox.some((o) => o.priority === 0)) return [];
    if (this.inboundActive()) return [];
    const next = this.outbox.find((o) => o.priority === 1);
    if (!next) return [];
    this.outbox = this.outbox.filter((o) => o !== next);
    return [next];
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.running && this.outbox.length > 0) {
        const sawBusy = await this.channel.quiet(this.t.idleMs, () => this.running);
        if (!this.running) break;
        if (sawBusy) {
          const backoff = this.t.backoffMinMs + this.random() * (this.t.backoffMaxMs - this.t.backoffMinMs);
          await sleep(this.clock, backoff);
          if (this.channel.busy) continue;
        }
        const batch = this.takeReady();
        if (batch.length === 0) {
          // An inbound message is in progress, or a reply waits for its slot: check again soon.
          const now = this.clock.now();
          const slot = Math.min(...this.outbox.map((o) => (o.notBefore ?? Infinity) - now));
          const poll = Math.min(500, Math.max(20, this.t.idleMs), slot > 0 ? slot : Infinity);
          await Promise.race([this.wake.wait(), sleep(this.clock, poll)]);
          continue;
        }
        const built: Array<{ o: Outgoing; frames: Frame[] }> = [];
        for (const o of batch) {
          const frames = o.build();
          if (frames && frames.length) built.push({ o, frames });
        }
        if (built.length === 0) continue;
        await this.transmit(built.flatMap((b) => b.frames));
        for (const b of built) b.o.sent?.();
      }
    } finally {
      this.pumping = false;
    }
  }

  private async transmit(framesIn: Frame[]): Promise<void> {
    const mtu = this.opts.transport.mtu;
    // Every frame leaves signed with this phone's current address (A18).
    const frames = framesIn.map((f) => this.copies.stamp({ ...f, peer: this.session.address }));
    const encoded = frames.map((f) => encodeFrame(f, mtu));
    const total = encoded.reduce((n, b) => n + b.length, 0);
    this.events.emit("sending", { active: true, bytes: total });
    try {
      for (let i = 0; i < frames.length; i++) {
        if (!this.running) return;
        if (i > 0) await sleep(this.clock, this.t.frameGapMs);
        await this.opts.transport.send(encoded[i]!);
        this.events.emit("frame", { direction: "out", frame: frames[i]!, bytes: encoded[i]!.length, at: this.clock.now() });
      }
    } catch (err) {
      this.events.emit("error", { code: 0, text: `send failed: ${String(err)}`, source: "local" });
    } finally {
      this.events.emit("sending", { active: false, bytes: total });
    }
  }
}
