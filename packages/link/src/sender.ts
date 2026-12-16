// The sender's link engine (laptop). SPEC §9 Rules, §11 Scheduling, A5, A18.
//
// A18, many phones: a message goes to every phone (peer 0) or to one phone's address. Each
// phone answers END with its own ACK or NACK, and the engine keeps them apart: a message is
// done once every phone expected to answer has ACKed. NACKs from several phones are served by
// one resend round (the union of what they miss). A phone that leaves two messages in a row
// unanswered stops being waited for until it is heard again.
//
// One pump serves the transmit queue in the A5 order: a resend round for a NACKed message,
// then replies to the receiver (ACK, RPC_RESULT), then the next new message. The frames of
// one message are never interleaved with anything else: HELLO while the receiver has not
// confirmed the session, the statements as they stream in (most urgent first, seq assigned
// in emission order), then END and a 6 s ACK/NACK window. Every message's frames stay in a
// retransmit store (last 5 messages) so late NACKs can still be served.

import {
  ALL_PHONES,
  ErrorCode,
  type Frame,
  FragmentBuffer,
  FrameType,
  type Hash4,
  type Hello,
  ProtocolError,
  SENDER_DIR,
  SendQueue,
  SenderSession,
  callKey,
  decodeError,
  decodeFrame,
  decodeJson,
  decodeNack,
  encodeAVariants,
  encodeEnd,
  encodeError,
  encodeFrame,
  encodeHello,
  encodeJson,
  encodeJsonVariants,
  fragmentFrames,
  frame,
  hash4Hex,
  isReplyTo,
  MAX_STATEMENTS,
  maxPayload,
  programHashSync,
} from "@cicada/protocol";
import { type Clock, type TimerHandle, type Transport, realClock, sleep } from "@cicada/transport";
import { CopyCounter } from "./copies";
import { Emitter } from "./emitter";
import type { FrameDirection } from "./receiver";
import { DEFAULT_TIMING, type LinkTiming } from "./timing";
import { ChannelWatch, Signal } from "./waiters";

export interface OutStatement {
  /** Statement name (left-hand side), for the send priority. */
  name: string;
  /** Minified statement text, as it will be hashed and decoded. */
  text: string;
}

export interface SenderEvents extends Record<string, unknown> {
  frame: { direction: FrameDirection; frame: Frame; bytes: number; at: number };
  rejected: { bytes: number; at: number };
  /** The first phone confirmed the session with HELLO_ACK ok = 1 (or answered at all). */
  synced: { session: number };
  /** A18: a phone joined the roster (`joined`), or moved off a taken address (`moved`). */
  phone: { address: number; nonce: Hash4 | null; joined: boolean };
  /** HELLO_ACK ok = 0: blocking "Receiver has a different Cicada version". Nothing more is sent. */
  /** A phone answered HELLO with another build. `room`: no phone that can read this laptop is left. */
  blocked: { session: number; peer: number; room: boolean };
  /** A statement is about to be transmitted for the first time. */
  statementSending: { msgId: number; seq: number; name: string };
  /** A statement left in a frame for the first time, with its seq. */
  statementSent: { msgId: number; seq: number; name: string; bytes: number; frames: number };
  /** A statement that cannot be sent (too large, error 0x04). It gets no seq. */
  statementDropped: { msgId: number; name: string; reason: string };
  /** END went out (first time); the message is fully transmitted once. `to`: 0 = every phone. */
  ended: { msgId: number; count: number; bytes: number; to: number };
  /** `peer` has the whole message (or gave up asking). */
  acked: { msgId: number; peer: number };
  nacked: { msgId: number; peer: number; missing: number[] };
  /** The ACK window closed and these phones never answered (empty: no phone is known yet). */
  unanswered: { msgId: number; peers: number[] };
  /** An ACTION from a phone, after the ACK is queued. Emitted once per (peer, msgId). */
  action: { peer: number; msgId: number; payload: unknown };
  /** A tool call from a phone. Answer with sendRpcResult. Emitted once per call key. */
  rpcCall: { peer: number; msgId: number; callId: number; key: string; name: string; args: unknown };
  error: { code: number; text: string; source: "remote" | "local" };
  sending: { active: boolean; bytes: number };
}

export interface SenderLinkOptions {
  transport: Transport;
  /** HELLO contents (library hash, dictionary, protocol id); frameMax comes from the transport, phones from the roster. */
  hello: Omit<Hello, "frameMax" | "phones">;
  clock?: Clock;
  random?: () => number;
  timing?: Partial<LinkTiming>;
}

interface Stored {
  msgId: number;
  /** 0: every phone. Otherwise the one phone it is for. */
  to: number;
  /** Each statement's frames in its smaller encoding (the first pass)... */
  frames: Map<number, Frame[]>;
  /** ...and in the other one, for every other retransmission (A16); null if it does not fit. */
  alt: Map<number, Frame[] | null>;
  /** Transmissions of each statement so far. */
  sends: Map<number, number>;
  end: Frame | null;
  /** ENDs transmitted so far; every other one is the padded form (A19). */
  endSends: number;
  /** END's payload fields, to build an END for one phone or with another reply spread. */
  endInfo: { count: number; mode: 0 | 1; programHash: Hash4 } | null;
  /** Phones that must ACK before the message is done. Grows when an unknown phone answers. */
  expected: Set<number>;
  /** NACKs received from each phone; each resend round sends one more copy (max 3). */
  nacks: Map<number, number>;
  /** Each phone's last NACK, as `seq:bitmap`: the same copy heard twice is one NACK (A16 copy numbers). */
  lastNack: Map<number, string>;
  /** Phones that ACKed: they have everything, or gave up. */
  acked: Set<number>;
}

interface Outbound {
  msgId: number;
  patch: boolean;
  to: number;
  queue: SendQueue<OutStatement>;
  texts: string[];
  stored: Stored;
  ended: boolean;
  more: Signal;
  sent: Promise<void>;
  markSent: () => void;
}

/** A message being written: push statements as they stream in, then end(). */
export interface OutboundMessage {
  readonly msgId: number;
  push(stmt: OutStatement): void;
  /** No more statements; END is sent after the last one. Resolves when END has been sent. */
  end(): Promise<void>;
}

type Job = { kind: "resend"; msgId: number; seqs: Set<number> } | { kind: "reply"; key: string; frames: Frame[] };

const STORE_SIZE = 5;
const MAX_RESEND_COPIES = 3;
/**
 * Until the receiver confirms the session, HELLO goes out again before every HELLO_EVERY-th
 * statement and once more before END. A receiver drops every frame of a session whose HELLO it
 * has not heard, so one HELLO lost to the room (or a phone that starts listening a moment late)
 * would otherwise cost the whole message. Over sound the phone cannot answer mid-message, so on
 * the first message this costs about one 17-byte frame per four statements; once the session is
 * confirmed it costs nothing.
 */
const HELLO_EVERY = 4;
const CALL_MEMORY = 256;
/**
 * How long a handled ACTION or call is remembered. A phone's retries all come within seconds;
 * the same key much later is a new message (its msgId wrapped, or it was reloaded without its
 * saved counters), not a retry.
 */
const DEDUPE_MS = 120_000;

export class SenderLink {
  readonly events = new Emitter<SenderEvents>();
  private readonly t: LinkTiming;
  private readonly clock: Clock;
  private readonly session: SenderSession;
  private readonly channel: ChannelWatch;
  private readonly wake = new Signal();
  private readonly store = new Map<number, Stored>();
  private messages: Outbound[] = [];
  private jobs: Job[] = [];
  /** The ACK window currently open, if any: who it waits for and who answered in it. */
  private window: { msgId: number; heard: Set<number>; waitFor: Set<number> | null; close: () => void } | null = null;
  private answeredMsgIds = new Set<number>();
  private lastSend = 0;
  /** Inbound return traffic: reassembly and what was already handled. */
  private inbound = new Map<string, { buf: FragmentBuffer; at: number }>();
  private copies = new CopyCounter();
  /** Answered tool calls: the result in both encodings, and how often it went out (A16). */
  private results = new Map<string, { variants: Frame[][]; sent: number }>();
  private running = false;
  private pumping = false;
  private unsubs: Array<() => void> = [];

  constructor(private readonly opts: SenderLinkOptions) {
    this.t = { ...DEFAULT_TIMING, ...opts.timing };
    this.clock = opts.clock ?? realClock;
    this.session = new SenderSession(opts.random);
    this.channel = new ChannelWatch(this.clock);
  }

  get sessionByte(): number {
    return this.session.session;
  }

  get synced(): boolean {
    return !this.session.needsHello && !this.session.blocked;
  }

  /** A18: addresses of the phones heard in this session that are still answering. */
  get phones(): number[] {
    return this.session.present();
  }

  /** A18: every phone heard in this session, including ones that went quiet. */
  get roster(): number[] {
    return [...this.session.roster.keys()];
  }

  get blocked(): boolean {
    return this.session.blocked;
  }

  /** Messages queued or being sent. */
  get pending(): number {
    return this.messages.length;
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
    void this.pump();
    if (this.t.beaconMs > 0) void this.beacon();
  }

  /**
   * A HELLO roll call: every phone that hears it answers with HELLO_ACK, spread over a few
   * more reply slots than there are known phones, so new ones have room to answer.
   */
  rollCall(): void {
    if (this.session.blocked) return;
    this.queueReply("roll-call", [this.helloFrame(Math.min(255, this.session.present().length + 2))]);
  }

  /** Fast links: a roll call whenever the link has been idle for beaconMs. */
  private async beacon(): Promise<void> {
    while (this.running) {
      await sleep(this.clock, this.t.beaconMs);
      if (!this.running) return;
      const idle = this.messages.length === 0 && this.jobs.length === 0 && !this.window;
      if (idle && this.clock.now() - this.lastSend >= this.t.beaconMs) this.rollCall();
    }
  }

  stop(): void {
    this.running = false;
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.window?.close();
    // Settle every message: whoever awaits `sent` (a turn on the console) must not hang.
    for (const m of this.messages) {
      m.ended = true;
      m.more.notify();
      m.markSent();
    }
    this.wake.notify();
    this.opts.transport.stop();
  }

  /** Reset: a new session byte, everything pending is dropped (the receiver starts over too). */
  reset(): void {
    this.session.reset();
    this.store.clear();
    this.jobs = [];
    for (const m of this.messages) {
      m.ended = true;
      m.more.notify();
      m.markSent();
    }
    this.messages = [];
    this.inbound.clear();
    this.results.clear();
    this.answeredMsgIds.clear();
    this.window?.close();
    this.wake.notify();
  }

  /** Starts a new outbound message (program or patch), for every phone or for one (`to`). */
  open(opts: { patch: boolean; to?: number }): OutboundMessage {
    const msgId = this.session.msgIds.next();
    const to = opts.to ?? ALL_PHONES;
    let markSent!: () => void;
    const sent = new Promise<void>((r) => (markSent = r));
    const m: Outbound = {
      msgId,
      patch: opts.patch,
      to,
      queue: new SendQueue<OutStatement>(),
      texts: [],
      stored: {
        msgId,
        to,
        frames: new Map(),
        alt: new Map(),
        sends: new Map(),
        end: null,
        endSends: 0,
        endInfo: null,
        expected: new Set(),
        nacks: new Map(),
        lastNack: new Map(),
        acked: new Set(),
      },
      ended: false,
      more: new Signal(),
      sent,
      markSent,
    };
    this.messages.push(m);
    this.wake.notify();
    return {
      msgId,
      push: (stmt) => {
        if (m.ended) throw new Error(`message ${msgId} already ended`);
        m.queue.push(stmt);
        m.more.notify();
        this.wake.notify();
      },
      end: () => {
        m.ended = true;
        m.more.notify();
        this.wake.notify();
        return m.sent;
      },
    };
  }

  /** A whole message at once. Resolves when its END has been sent. */
  send(statements: readonly OutStatement[], opts: { patch: boolean; to?: number }): { msgId: number; sent: Promise<void> } {
    const m = this.open(opts);
    for (const s of statements) m.push(s);
    return { msgId: m.msgId, sent: m.end() };
  }

  /** Answers a phone's tool call; the result is cached so a repeated RPC_CALL gets it again. */
  sendRpcResult(peer: number, msgId: number, callId: number, body: { ok: true; d: unknown } | { ok: false; e: string }): void {
    const key = this.rpcKey(peer, msgId, callId);
    const header = { dir: SENDER_DIR, type: FrameType.RPC_RESULT, session: this.session.session, msgId, seq: callId, patch: false, peer } as const;
    const variants: Frame[][] = [];
    for (const enc of encodeJsonVariants(body)) {
      try {
        const frames = fragmentFrames({ ...header, codec: enc.codec }, enc.bytes, this.opts.transport.mtu);
        // The second encoding only when it costs no extra frame.
        if (!variants.length || frames.length <= variants[0]!.length) variants.push(frames);
      } catch {
        // this encoding is too large even when fragmented
      }
    }
    if (!variants.length) {
      // Too large either way: answer with an error the phone can show.
      const err = encodeJson({ ok: false, e: "result too large" });
      variants.push(fragmentFrames({ ...header, codec: err.codec }, err.bytes, this.opts.transport.mtu));
    }
    this.results.set(key, { variants, sent: 1 });
    if (this.results.size > CALL_MEMORY) this.results.delete(this.results.keys().next().value!);
    this.queueReply(`rpc:${key}`, variants[0]!);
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
    this.events.emit("frame", { direction: "in", frame: f, bytes: bytes.length, at });
    const wasSynced = this.synced;
    const d = this.session.handle(f, at);
    if (d.kind === "drop") return;
    if (d.kind === "version-mismatch") {
      this.events.emit("blocked", { session: f.session, peer: d.peer, room: this.session.blocked });
      this.wake.notify();
      return;
    }
    if (d.kind === "address-taken") {
      // Two phones on one address: the newcomer (this nonce) picks another and answers again.
      const payload = encodeError({ code: ErrorCode.ADDRESS_TAKEN, text: hash4Hex(d.nonce) }, maxPayload(this.opts.transport.mtu));
      const err = frame({ dir: SENDER_DIR, type: FrameType.ERROR, session: this.session.session, msgId: 0, peer: d.peer, payload });
      this.queueReply(`taken:${d.peer}:${hash4Hex(d.nonce)}`, [err]);
      return;
    }
    if (!wasSynced && this.synced) this.events.emit("synced", { session: f.session });
    if (d.joined) this.events.emit("phone", { address: d.peer, nonce: this.session.roster.get(d.peer)?.nonce ?? null, joined: true });
    if (d.kind === "synced") return;

    switch (f.type) {
      case FrameType.ACK:
        if (this.isAnswerToStored(f)) {
          const stored = this.store.get(f.msgId)!;
          if (stored.to === ALL_PHONES) stored.expected.add(f.peer);
          const first = !stored.acked.has(f.peer);
          stored.acked.add(f.peer);
          // Resends still queued from earlier NACKs are moot once every phone has it; they
          // would only hold up the phones' own frames (tool calls wait for a quiet channel).
          if (this.isDone(stored)) this.jobs = this.jobs.filter((j) => !(j.kind === "resend" && j.msgId === f.msgId));
          this.answer(f.msgId, f.peer, () => first && this.events.emit("acked", { msgId: f.msgId, peer: f.peer }));
        }
        return;
      case FrameType.NACK:
        if (this.isAnswerToStored(f)) this.onNack(f);
        return;
      case FrameType.ACTION:
        this.onAction(f);
        return;
      case FrameType.RPC_CALL:
        this.onRpcCall(f);
        return;
      case FrameType.ERROR: {
        const e = decodeError(f.payload);
        if (e) this.events.emit("error", { ...e, source: "remote" });
        return;
      }
      default:
        return;
    }
  }

  private isAnswerToStored(f: Frame): boolean {
    if (!isReplyTo(f, SENDER_DIR, f.msgId, [FrameType.ACK, FrameType.NACK])) return false;
    const stored = this.store.get(f.msgId);
    return !!stored && (stored.to === ALL_PHONES || stored.to === f.peer);
  }

  /** Phones still owed the whole message. */
  private outstanding(stored: Stored): number[] {
    return [...stored.expected].filter((p) => !stored.acked.has(p));
  }

  /** Every phone it was expected to reach has ACKed. No more resends. */
  private isDone(stored: Stored): boolean {
    return stored.expected.size > 0 && this.outstanding(stored).length === 0;
  }

  private hasResend(msgId: number): boolean {
    return this.jobs.some((j) => j.kind === "resend" && j.msgId === msgId);
  }

  private answer(msgId: number, peer: number, emit: () => void): void {
    this.answeredMsgIds.add(msgId);
    emit();
    const w = this.window;
    if (w?.msgId !== msgId) return;
    w.heard.add(peer);
    // Close as soon as everyone it waits for has spoken; with nobody known, the first answer.
    if (!w.waitFor || [...w.waitFor].every((p) => w.heard.has(p))) w.close();
  }

  private onNack(f: Frame): void {
    const missing = decodeNack(f.payload);
    const stored = this.store.get(f.msgId)!;
    // A repeated NACK carries the next copy number in seq; the same seq and bitmap again is the
    // same transmission heard twice (an echo, or a duplicating channel). Answering it would cost
    // a whole extra resend round and raise the copy count for nothing.
    const id = `${f.seq}:${[...f.payload].join(",")}`;
    if (stored.lastNack.get(f.peer) === id || stored.acked.has(f.peer)) return;
    stored.lastNack.set(f.peer, id);
    if (stored.to === ALL_PHONES) stored.expected.add(f.peer);
    const seqs = missing.filter((s) => stored.frames.has(s));
    stored.nacks.set(f.peer, (stored.nacks.get(f.peer) ?? 0) + 1);
    this.answer(f.msgId, f.peer, () => this.events.emit("nacked", { msgId: f.msgId, peer: f.peer, missing }));
    const pending = this.jobs.find((j): j is Extract<Job, { kind: "resend" }> => j.kind === "resend" && j.msgId === f.msgId);
    if (pending) for (const s of seqs) pending.seqs.add(s);
    else this.jobs.push({ kind: "resend", msgId: f.msgId, seqs: new Set(seqs) });
    this.wake.notify();
  }

  /**
   * The phone's address and, once it has joined, its nonce: a different phone that later
   * takes the same address counts its msgIds from its own start.
   */
  private phoneKey(peer: number): string {
    const nonce = this.session.roster.get(peer)?.nonce;
    return nonce ? `${peer}.${hash4Hex(nonce)}` : String(peer);
  }

  /** A phone's call: the server's call key (SPEC §13), qualified by the phone's nonce. */
  private rpcKey(peer: number, msgId: number, callId: number): string {
    const base = callKey(this.session.session, peer, msgId, callId);
    const nonce = this.session.roster.get(peer)?.nonce;
    return nonce ? `${base}:${hash4Hex(nonce)}` : base;
  }

  /** The reassembly buffer for `key`, unless it is missing or too old to be a retry. */
  private recent(key: string): FragmentBuffer | undefined {
    const e = this.inbound.get(key);
    if (!e) return undefined;
    if (this.clock.now() - e.at > DEDUPE_MS) {
      this.inbound.delete(key);
      return undefined;
    }
    return e.buf;
  }

  private onAction(f: Frame): void {
    // Each phone counts its own msgIds, so the phone is part of the key.
    const key = `A:${this.phoneKey(f.peer)}:${f.msgId}`;
    let buf = this.recent(key);
    const ack = frame({ dir: SENDER_DIR, type: FrameType.ACK, session: this.session.session, msgId: f.msgId, peer: f.peer });
    if (buf?.complete) {
      this.queueReply(`ack:${f.peer}:${f.msgId}`, [ack]); // a retry: our ACK was lost
      return;
    }
    if (!buf) this.remember(key, (buf = new FragmentBuffer()));
    const done = buf.add(f);
    if (!done) return;
    const payload = decodeJson(done.bytes, done.codec);
    if (payload === undefined) {
      this.inbound.delete(key);
      this.events.emit("error", { code: 0, text: "ACTION could not be decoded", source: "local" });
      return;
    }
    this.queueReply(`ack:${f.peer}:${f.msgId}`, [ack]);
    this.events.emit("action", { peer: f.peer, msgId: f.msgId, payload });
  }

  private onRpcCall(f: Frame): void {
    const key = this.rpcKey(f.peer, f.msgId, f.seq);
    let buf = this.recent(`R:${key}`);
    if (buf?.complete) {
      // A retry: the result was lost. Send it in the other encoding this time (A16).
      const result = this.results.get(key);
      if (result) this.queueReply(`rpc:${key}`, result.variants[result.sent++ % result.variants.length]!);
      return; // otherwise the call is still running
    }
    if (!buf) this.remember(`R:${key}`, (buf = new FragmentBuffer()));
    const done = buf.add(f);
    if (!done) return;
    const body = decodeJson(done.bytes, done.codec) as { n?: unknown; a?: unknown } | undefined;
    if (!body || typeof body.n !== "string") {
      this.inbound.delete(`R:${key}`);
      this.events.emit("error", { code: 0, text: "RPC_CALL could not be decoded", source: "local" });
      return;
    }
    this.events.emit("rpcCall", { peer: f.peer, msgId: f.msgId, callId: f.seq, key, name: body.n, args: body.a ?? {} });
  }

  private remember(key: string, buf: FragmentBuffer): void {
    this.inbound.delete(key);
    this.inbound.set(key, { buf, at: this.clock.now() });
    if (this.inbound.size > CALL_MEMORY) this.inbound.delete(this.inbound.keys().next().value!);
  }

  private queueReply(key: string, frames: Frame[]): void {
    if (this.jobs.some((j) => j.kind === "reply" && j.key === key)) return;
    this.jobs.push({ kind: "reply", key, frames });
    this.wake.notify();
  }

  // -------------------------------------------------------------------------------------
  // Transmit queue (A5 order)

  private nextJob(): Job | Outbound | null {
    const resend = this.jobs.find((j) => j.kind === "resend");
    if (resend) {
      this.jobs = this.jobs.filter((j) => j !== resend);
      return resend;
    }
    const reply = this.jobs.find((j) => j.kind === "reply");
    if (reply) {
      this.jobs = this.jobs.filter((j) => j !== reply);
      return reply;
    }
    const m = this.messages[0];
    if (m && (m.queue.size > 0 || m.ended)) return m;
    return null;
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.running) {
        if (this.session.blocked) {
          await this.wake.wait();
          continue;
        }
        const job = this.nextJob();
        if (!job) {
          await this.wake.wait();
          continue;
        }
        await this.channel.quiet(this.t.senderGuardMs, () => this.running);
        if (!this.running) break;
        if ("kind" in job) {
          if (job.kind === "resend") await this.resend(job.msgId, job.seqs);
          else await this.transmit(job.frames);
        } else {
          await this.sendMessage(job);
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  /** HELLO to every phone; `phones` is the reply spread (default: the phones expected to answer). */
  private helloFrame(phones = this.replySpread()): Frame {
    const payload = encodeHello({ ...this.opts.hello, frameMax: this.opts.transport.mtu, phones });
    return frame({ dir: SENDER_DIR, type: FrameType.HELLO, session: this.session.session, msgId: 0, payload });
  }

  /** How many phones will answer a frame to every phone: the present ones, at least 1. */
  private replySpread(): number {
    return Math.max(1, Math.min(255, this.session.present().length));
  }

  /**
   * END for a round. One phone left to answer: addressed to it, so the others (which re-ACK
   * every END they hear) stay quiet. Otherwise to everyone the message was for.
   */
  /** The next END to transmit for a repeat: the normal and padded forms alternate (A19). */
  private nextEnd(stored: Stored): Frame {
    return this.endFor(stored, this.outstanding(stored), stored.endSends++ % 2 === 1);
  }

  private endFor(stored: Stored, targets: number[] = this.outstanding(stored), padded = false): Frame {
    const to = stored.to !== ALL_PHONES ? stored.to : targets.length === 1 ? targets[0]! : ALL_PHONES;
    const phones = to === ALL_PHONES ? this.replySpread() : 1;
    return frame({
      dir: SENDER_DIR,
      type: FrameType.END,
      session: this.session.session,
      msgId: stored.msgId,
      peer: to,
      payload: encodeEnd({ ...stored.endInfo!, phones }, { padded }),
    });
  }

  /** How long to listen for answers to an END that `phones` phones will reply to. */
  private windowMs(phones: number): number {
    return this.t.ackWindowMs + Math.max(0, phones - 1) * this.t.replySlotMs;
  }

  private async sendMessage(m: Outbound): Promise<void> {
    const session = this.session.session;
    const mtu = this.opts.transport.mtu;
    let started = false;
    const begin = async () => {
      if (started) return;
      started = true;
      this.events.emit("sending", { active: true, bytes: 0 });
      // With several phones in the room, one more may be listening that missed every HELLO so
      // far (it drops all frames until it hears one): each message to everyone opens with one.
      const room = m.to === ALL_PHONES && this.session.roster.size >= 2;
      if (this.session.needsHello || room) await this.transmitOne(this.helloFrame(), false);
    };

    this.keep(m.stored);
    let bytes = 0;
    while (this.running && this.session.session === session) {
      const stmt = m.queue.shift();
      if (stmt) {
        if (m.texts.length >= MAX_STATEMENTS) {
          this.events.emit("statementDropped", { msgId: m.msgId, name: stmt.name, reason: `more than ${MAX_STATEMENTS} statements` });
          continue;
        }
        const [enc, other] = encodeAVariants(stmt.text);
        const seq = m.texts.length;
        const header = { dir: SENDER_DIR, type: FrameType.STMT, session, msgId: m.msgId, seq, patch: m.patch, peer: m.to } as const;
        let frames: Frame[];
        try {
          frames = fragmentFrames({ ...header, codec: enc.codec }, enc.bytes, mtu);
        } catch (err) {
          const reason = err instanceof ProtocolError ? err.message : String(err);
          this.events.emit("statementDropped", { msgId: m.msgId, name: stmt.name, reason });
          continue;
        }
        let alt: Frame[] | null = null;
        try {
          alt = fragmentFrames({ ...header, codec: other.codec }, other.bytes, mtu);
        } catch {
          // the other encoding does not fit: resends repeat the first one
        }
        // Only when it costs no extra frame: each one more is one more chance to lose the lot.
        if (alt && alt.length > frames.length) alt = null;
        m.texts.push(stmt.text);
        m.stored.frames.set(seq, frames);
        m.stored.alt.set(seq, alt);
        m.stored.sends.set(seq, 1);
        await begin();
        if (seq > 0 && seq % HELLO_EVERY === 0 && this.session.needsHello) await this.transmitOne(this.helloFrame(), true);
        this.events.emit("statementSending", { msgId: m.msgId, seq, name: stmt.name });
        for (const f of frames) bytes += await this.transmitOne(f, true);
        this.events.emit("statementSent", { msgId: m.msgId, seq, name: stmt.name, bytes: enc.bytes.length, frames: frames.length });
        continue;
      }
      if (m.ended) break;
      await m.more.wait();
    }
    if (!this.running || this.session.session !== session) return;

    await begin();
    m.stored.endInfo = { count: m.texts.length, mode: m.patch ? 1 : 0, programHash: programHashSync(m.texts) };
    m.stored.expected = new Set(m.to !== ALL_PHONES ? [m.to] : this.session.present());
    const end = (m.stored.end = this.endFor(m.stored, m.to !== ALL_PHONES ? [m.to] : []));
    m.stored.endSends = 1;
    // A receiver that missed every HELLO so far still adopts the session here, then asks for
    // what it is missing when END arrives.
    if (this.session.needsHello && m.texts.length > 1) await this.transmitOne(this.helloFrame(), true);
    bytes += await this.transmitOne(end, true);
    this.events.emit("sending", { active: false, bytes });
    this.events.emit("ended", { msgId: m.msgId, count: m.texts.length, bytes, to: m.to });
    m.markSent();
    if (this.messages[0] === m) this.messages.shift();

    await this.awaitWindow(m.stored);
    if (this.isDone(m.stored) || this.hasResend(m.msgId)) return;
    if (!this.session.needsHello) {
      await this.probe(m.msgId);
      return;
    }
    // The receiver never answered and has not confirmed the session. If it heard HELLO but
    // lost END, it asks for END once its 8 s stall timer fires; give that answer time to
    // arrive. If nothing comes, it probably missed HELLO and dropped every frame: send the
    // whole message again, with HELLO, a few times.
    const unanswered = () => this.session.needsHello && !this.answeredMsgIds.has(m.msgId);
    if (this.running && this.session.session === session && unanswered()) await this.awaitWindow(m.stored, this.stallAnswerMs());
    for (let round = 0; round < this.t.maxBlindRounds; round++) {
      if (!this.running || this.session.session !== session || !unanswered()) return;
      await this.channel.quiet(this.t.senderGuardMs, () => this.running);
      await this.transmit([this.helloFrame(), ...[...m.stored.frames.keys()].flatMap((s) => this.nextFrames(m.stored, s)), end]);
      await this.awaitWindow(m.stored);
      if (this.running && this.session.session === session && unanswered()) await this.awaitWindow(m.stored, this.stallAnswerMs());
    }
  }

  /**
   * A resend round: the missing statements (all their fragments), then END. A message that
   * keeps being NACKed is on a bad channel, so round n sends n copies (up to 3) of each
   * missing statement and of END. Duplicates are harmless (frames are idempotent), and on a
   * good channel the first round is the only one, so it costs nothing there.
   */
  private async resend(msgId: number, seqs: Set<number>): Promise<void> {
    const stored = this.store.get(msgId);
    if (!stored?.end || this.isDone(stored)) return;
    // The phone on the worst channel sets the pace: copies follow its NACK count.
    const worst = Math.max(1, ...[...stored.nacks.entries()].filter(([p]) => !stored.acked.has(p)).map(([, n]) => n));
    const copies = Math.min(MAX_RESEND_COPIES, worst);
    const order = [...seqs].filter((s) => stored.frames.has(s)).sort((a, b) => a - b);
    const frames: Frame[] = [];
    for (let i = 0; i < copies; i++) frames.push(...order.flatMap((s) => this.nextFrames(stored, s)));
    for (let i = 0; i < copies; i++) frames.push(this.nextEnd(stored));
    await this.transmit(frames, () => this.isDone(stored));
    if (this.isDone(stored)) return;
    await this.awaitWindow(stored);
    if (!this.isDone(stored) && !this.hasResend(msgId)) await this.probe(msgId);
  }

  /**
   * A statement's frames for its next transmission. Encodings alternate (A16): a frame whose
   * sound fails in this room tends to fail the same way again, and other bytes make other tones.
   */
  private nextFrames(stored: Stored, seq: number): Frame[] {
    const n = stored.sends.get(seq) ?? 1;
    stored.sends.set(seq, n + 1);
    const alt = stored.alt.get(seq);
    return n % 2 === 1 && alt ? alt : (stored.frames.get(seq) ?? []);
  }

  /**
   * No ACK or NACK came back: the NACK or ACK was lost, or (for a short message) every frame
   * was. END again makes the receiver answer: ACK if it has everything (it re-ACKs finished
   * messages), NACK otherwise, or a NACK for everything if it never heard the message.
   * Probe n sends END n times.
   */
  private async probe(msgId: number): Promise<void> {
    const session = this.session.session;
    for (let n = 1; n <= this.t.maxEndProbes; n++) {
      const stored = this.store.get(msgId);
      if (!this.running || this.session.session !== session || !stored?.end) return;
      if (this.hasResend(msgId) || this.isDone(stored)) return; // a late NACK or ACK arrived
      await this.channel.quiet(this.t.senderGuardMs, () => this.running);
      await this.transmit(Array.from({ length: n }, () => this.nextEnd(stored)));
      await this.awaitWindow(stored);
      if (this.isDone(stored) || this.hasResend(msgId)) return;
    }
    // Still silent: those phones have probably gone. Two messages like this and the laptop
    // stops waiting for them (they rejoin the moment they are heard again).
    const stored = this.store.get(msgId);
    if (stored && this.session.session === session) for (const p of this.outstanding(stored)) this.session.missed(p);
  }

  /** Keeps a message's frames for late NACKs: the last 5 messages. */
  private keep(s: Stored): void {
    this.store.set(s.msgId, s);
    while (this.store.size > STORE_SIZE) this.store.delete(this.store.keys().next().value!);
  }

  /**
   * Extra listening time after an unanswered window, long enough for a receiver that lost END
   * to reach its stall timeout, wait for the quiet channel and the backoff, and reply.
   */
  private stallAnswerMs(): number {
    return Math.max(0, this.t.stallMs + this.t.idleMs + this.t.backoffMaxMs + 4000 - this.t.ackWindowMs);
  }

  /**
   * Listens for ACK/NACK: 6 s, plus one reply slot for each phone after the first. Closes early
   * once every phone still owed the message has answered (with nobody known yet, the first
   * answer). Resolves whether anyone answered. If a phone is mid-reply when time is up, waits.
   */
  private awaitWindow(stored: Stored, ms?: number): Promise<boolean> {
    const msgId = stored.msgId;
    const owed = this.outstanding(stored);
    const waitFor = owed.length ? new Set(owed) : null;
    const length = ms ?? this.windowMs(stored.to === ALL_PHONES ? (waitFor?.size ?? 1) : 1);
    return new Promise((resolve) => {
      let timer: TimerHandle | null = null;
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        this.clock.clearTimeout(timer);
        let answered = false;
        if (this.window?.msgId === msgId) {
          const heard = this.window.heard;
          answered = heard.size > 0;
          const silent = waitFor ? [...waitFor].filter((p) => !heard.has(p)) : [];
          if (!answered || silent.length) this.events.emit("unanswered", { msgId, peers: silent });
          this.window = null;
        }
        resolve(answered);
      };
      this.window = { msgId, heard: new Set(), waitFor, close };
      const expire = async () => {
        while (this.channel.busy && !closed && this.running) await this.channel.changed();
        // A reply that just finished is delivered right after the channel goes quiet.
        await sleep(this.clock, 50);
        close();
      };
      timer = this.clock.setTimeout(() => void expire(), length);
    });
  }

  /** Sends frames in order; `stop` is checked before each one. */
  private async transmit(frames: Frame[], stop: () => boolean = () => false): Promise<number> {
    let bytes = 0;
    this.events.emit("sending", { active: true, bytes: 0 });
    for (let i = 0; i < frames.length && !stop(); i++) bytes += await this.transmitOne(frames[i]!, i > 0);
    this.events.emit("sending", { active: false, bytes });
    return bytes;
  }

  private async transmitOne(frameIn: Frame, gap: boolean): Promise<number> {
    if (!this.running || this.session.blocked) return 0;
    const f = this.copies.stamp(frameIn);
    if (gap) await sleep(this.clock, this.t.frameGapMs);
    // Never start a frame over someone else's (our own frames have finished by now).
    while (this.channel.busy && this.running) await this.channel.changed();
    const bytes = encodeFrame(f, this.opts.transport.mtu);
    try {
      await this.opts.transport.send(bytes);
    } catch (err) {
      this.events.emit("error", { code: 0, text: `send failed: ${String(err)}`, source: "local" });
      return 0;
    }
    this.lastSend = this.clock.now();
    this.events.emit("frame", { direction: "out", frame: f, bytes: bytes.length, at: this.lastSend });
    return bytes.length;
  }
}
