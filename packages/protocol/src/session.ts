// Sessions, message ids and call ids (SPEC §9 "Sessions, message ids and scheduling", A5).
// Pure state machines: they decide what a frame means and what to answer, and leave timing
// and transmission to the sender and receiver apps.

import { ALL_PHONES, type Dir, type Frame, FrameType, MAX_ADDRESS, MIN_ADDRESS, RECEIVER_DIR, SENDER_DIR } from "./frames";
import { type Hash4, type Hello, type HelloAck, decodeHello, decodeHelloAck, hash4Equal, helloMismatch } from "./payloads";
import type { ErrorCode } from "./errors";

/** A random session byte, never 0, and never `avoid` (the session being replaced on Reset). */
export function randomSession(avoid?: number, random: () => number = defaultRandom): number {
  for (;;) {
    const s = 1 + Math.floor(random() * 255);
    if (s !== avoid) return s;
  }
}

/** A phone address, 1-254, never `avoid` (the address it is moving away from). */
export function randomAddress(avoid?: number, random: () => number = defaultRandom): number {
  for (;;) {
    const a = MIN_ADDRESS + Math.floor(random() * (MAX_ADDRESS - MIN_ADDRESS + 1));
    if (a !== avoid && a <= MAX_ADDRESS) return a;
  }
}

/** A phone's 4-byte identity nonce (A18). */
export function randomNonce(random: () => number = defaultRandom): Hash4 {
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) out[i] = Math.floor(random() * 256) & 0xff;
  return out;
}

function defaultRandom(): number {
  const b = new Uint8Array(1);
  crypto.getRandomValues(b);
  return b[0]! / 256;
}

/** A side's own message counter: 1 to 255, wrapping back to 1. 0 belongs to HELLO. */
export class MsgIdCounter {
  private last: number;
  constructor(last = 0) {
    this.last = last;
  }
  next(): number {
    this.last = this.last >= 255 ? 1 : this.last + 1;
    return this.last;
  }
  get current(): number {
    return this.last;
  }
}

/** The receiver's call ids, carried in `seq` of RPC frames: 0 to 255 per session, wrapping. */
export class CallIdAllocator {
  private n: number;
  /** `last`: the id handed out last (a saved value after a reload); -1 for none yet. */
  constructor(last = -1) {
    this.n = last;
  }
  next(): number {
    this.n = (this.n + 1) & 0xff;
    return this.n;
  }
  get current(): number {
    return this.n;
  }
}

/** Frame types that answer a message; their msgId belongs to the side that receives them. */
export const REPLY_TYPES: ReadonlySet<FrameType> = new Set([FrameType.ACK, FrameType.NACK, FrameType.HELLO_ACK, FrameType.RPC_RESULT]);

export type MsgIdOwner = "local" | "remote" | "hello" | "either";

/**
 * Whose counter a received frame's msgId comes from (A5): a reply answers one of our own
 * messages ("local"); any other type is the peer's own message ("remote"). HELLO and
 * HELLO_ACK use msgId 0 ("hello"). ERROR carries whichever msgId it relates to ("either").
 */
export function msgIdOwner(f: Pick<Frame, "type" | "msgId">): MsgIdOwner {
  if (f.type === FrameType.HELLO || f.type === FrameType.HELLO_ACK) return "hello";
  if (f.type === FrameType.ERROR) return "either";
  return REPLY_TYPES.has(f.type) ? "local" : "remote";
}

/** Whether `reply` answers our message `msgId` with the expected reply type. */
export function isReplyTo(reply: Pick<Frame, "type" | "dir" | "msgId">, localDir: Dir, msgId: number, types: readonly FrameType[]): boolean {
  return reply.dir !== localDir && types.includes(reply.type) && msgIdOwner(reply) === "local" && reply.msgId === msgId;
}

export type Drop = { kind: "drop"; reason: "echo" | "no-session" | "other-session" | "other-peer" | "bad-hello" | "unconfirmed-hello" };

// ---------------------------------------------------------------------------------------
// Receiver (phone)

export type ReceiverDecision =
  | Drop
  | { kind: "accept" }
  /** Answer with HELLO_ACK. `reset`: a new session replaced the old one ("New session"). */
  | { kind: "hello"; ack: HelloAck; reset: boolean; mismatch: ErrorCode | null }
  /** A new session's HELLO was confirmed by this frame: reset, answer HELLO_ACK, take the frame. */
  | { kind: "adopted"; ack: HelloAck };

export class ReceiverSession {
  private sessionByte: number | null;
  /**
   * A HELLO for a new session while one is held, waiting to be confirmed. CRC-8 lets about one
   * corrupt frame in 256 through: a HELLO with a damaged session byte must not wipe the screen.
   * A second HELLO, or any later frame, with the same session confirms it.
   */
  private pending: { session: number; ack: HelloAck } | null = null;
  /** This phone's address (A18): downlink frames for another address are not for it. */
  address: number;
  /** This phone's identity nonce, sent in HELLO_ACK. */
  nonce: Hash4;

  /**
   * `ours` is what this build can decode. `persisted` is the session saved with the base
   * program (SPEC §12), so a reloaded receiver keeps accepting frames without a new HELLO.
   */
  constructor(
    private readonly ours: Pick<Hello, "libHash" | "dictId" | "dictHash">,
    persisted: number | null = null,
    identity: { address: number; nonce: Hash4 } = { address: MIN_ADDRESS, nonce: new Uint8Array(4) },
  ) {
    this.sessionByte = persisted;
    this.address = identity.address;
    this.nonce = identity.nonce;
  }

  get session(): number | null {
    return this.sessionByte;
  }

  handle(f: Frame): ReceiverDecision {
    if (f.dir === RECEIVER_DIR) return { kind: "drop", reason: "echo" };
    if (f.peer !== ALL_PHONES && f.peer !== this.address) return { kind: "drop", reason: "other-peer" };
    if (f.type === FrameType.HELLO) {
      const hello = decodeHello(f.payload);
      if (!hello || f.session === 0) return { kind: "drop", reason: "bad-hello" };
      const mismatch = helloMismatch(hello, this.ours);
      if (mismatch !== null) return { kind: "hello", ack: { ...hello, ok: false, nonce: this.nonce }, reset: false, mismatch };
      const ack: HelloAck = { ...hello, ok: true, nonce: this.nonce };
      const reset = this.sessionByte !== null && this.sessionByte !== f.session;
      if (reset && this.pending?.session !== f.session) {
        this.pending = { session: f.session, ack };
        return { kind: "drop", reason: "unconfirmed-hello" };
      }
      this.pending = null;
      this.sessionByte = f.session;
      return { kind: "hello", ack, reset, mismatch: null };
    }
    if (this.pending && f.session === this.pending.session) {
      // The frame after a new session's HELLO confirms it: adopt it, then take the frame.
      const { ack } = this.pending;
      this.pending = null;
      this.sessionByte = f.session;
      return { kind: "adopted", ack };
    }
    if (this.sessionByte === null) return { kind: "drop", reason: "no-session" };
    if (f.session !== this.sessionByte) return { kind: "drop", reason: "other-session" };
    return { kind: "accept" };
  }
}

// ---------------------------------------------------------------------------------------
// Sender (laptop)

export type SenderDecision =
  | Drop
  | { kind: "accept"; peer: number; joined: boolean }
  /** HELLO_ACK ok = 1 from `peer`. `joined`: a phone the roster did not hold. */
  | { kind: "synced"; peer: number; joined: boolean }
  /** HELLO_ACK from a second phone on an address already taken: ask the one with `nonce` to move. */
  | { kind: "address-taken"; peer: number; nonce: Hash4 }
  /** HELLO_ACK ok = 0: show the blocking "different Cicada version" error, send nothing more. */
  | { kind: "version-mismatch"; peer: number };

/** A phone the laptop has heard in this session (A18). */
export interface RosterEntry {
  address: number;
  /** From its HELLO_ACK; null when the phone was first heard through another frame. */
  nonce: Hash4 | null;
  lastHeard: number;
  /** Messages in a row it never answered; past a limit it counts as gone until heard again. */
  misses: number;
}

/** Messages in a row a phone may leave unanswered before the laptop stops waiting for it. */
export const MAX_MISSES = 2;

export class SenderSession {
  private sessionByte: number;
  private acked = false;
  private blockedFlag = false;
  /**
   * Phones that answered HELLO with ok = 0 (another build). They are left out; the room is
   * blocked only while no phone that can read this laptop has answered.
   */
  readonly incompatible = new Set<number>();
  readonly msgIds = new MsgIdCounter();
  /** Phones heard in this session, by address (A18). */
  readonly roster = new Map<number, RosterEntry>();

  constructor(private readonly random: () => number = defaultRandom) {
    this.sessionByte = randomSession(undefined, random);
  }

  get session(): number {
    return this.sessionByte;
  }

  /** True until a HELLO_ACK with ok = 1 arrives for the current session. */
  get needsHello(): boolean {
    return !this.acked && !this.blockedFlag;
  }

  /** True after HELLO_ACK ok = 0. */
  get blocked(): boolean {
    return this.blockedFlag;
  }

  /** Reset: a new session byte, so the receiver drops its program and starts over. */
  reset(): void {
    this.sessionByte = randomSession(this.sessionByte, this.random);
    this.acked = false;
    this.blockedFlag = false;
    this.roster.clear();
    this.incompatible.clear();
  }

  /** Phones that are expected to answer: heard, and not gone quiet for MAX_MISSES messages. */
  present(): number[] {
    return [...this.roster.values()].filter((e) => e.misses < MAX_MISSES).map((e) => e.address);
  }

  handle(f: Frame, now = 0): SenderDecision {
    if (f.dir === SENDER_DIR) return { kind: "drop", reason: "echo" };
    if (f.session !== this.sessionByte) return { kind: "drop", reason: "other-session" };
    const known = this.roster.get(f.peer);
    if (f.type === FrameType.HELLO_ACK) {
      const ack = decodeHelloAck(f.payload);
      if (!ack) return { kind: "drop", reason: "bad-hello" };
      if (!ack.ok) {
        // A phone on another build cannot read this laptop. Leave it out; with no other phone
        // to talk to, the laptop stops sending (it cannot speak a language the phone lacks).
        this.incompatible.add(f.peer);
        this.roster.delete(f.peer);
        if (!this.acked) this.blockedFlag = true;
        return { kind: "version-mismatch", peer: f.peer };
      }
      this.incompatible.delete(f.peer);
      this.blockedFlag = false;
      if (known?.nonce && !hash4Equal(known.nonce, ack.nonce)) return { kind: "address-taken", peer: f.peer, nonce: ack.nonce };
      this.acked = true;
      if (known) {
        known.nonce = ack.nonce;
        known.lastHeard = now;
        known.misses = 0;
      } else {
        this.roster.set(f.peer, { address: f.peer, nonce: ack.nonce, lastHeard: now, misses: 0 });
      }
      return { kind: "synced", peer: f.peer, joined: !known };
    }
    // Any other frame from a phone carrying our session proves it adopted the session, so a
    // lost HELLO_ACK does not keep HELLO going forever, and the phone joins the roster.
    if (!this.blockedFlag) this.acked = true;
    if (known) {
      known.lastHeard = now;
      known.misses = 0;
    } else {
      this.roster.set(f.peer, { address: f.peer, nonce: null, lastHeard: now, misses: 0 });
    }
    return { kind: "accept", peer: f.peer, joined: !known };
  }

  /** A phone left a whole message unanswered: after MAX_MISSES in a row it stops being waited for. */
  missed(address: number): void {
    const e = this.roster.get(address);
    if (e) e.misses++;
  }
}

// ---------------------------------------------------------------------------------------
// RPC deduplication (SPEC §13): duplicate RPC_CALL frames run the tool once.

/**
 * The server's call key: "<session>:<peer>:<msgId>:<callId>" (A5, A18, SPEC §8). Each phone
 * counts its own msgIds, so two phones' first calls differ only by address.
 */
export function callKey(session: number, peer: number, msgId: number, callId: number): string {
  return `${session}:${peer}:${msgId}:${callId}`;
}

/**
 * Remembers each call's result by key. A second call with the same key gets the first
 * call's promise, finished or not, so the work runs exactly once. A call that failed is
 * forgotten, so a retry runs it again. Keys older than `ttlMs` are forgotten (a phone's
 * retries all come within seconds; an old key seen again is a new call after msgId wrap),
 * and the oldest go past `capacity`.
 */
export class CallCache<T> {
  private entries = new Map<string, { p: Promise<T>; at: number }>();
  constructor(
    private readonly capacity = 512,
    private readonly ttlMs = 10 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  run(key: string, work: () => Promise<T>): Promise<T> {
    const t = this.now();
    const hit = this.entries.get(key);
    if (hit && t - hit.at <= this.ttlMs) return hit.p;
    if (hit) this.entries.delete(key);
    let p: Promise<T>;
    try {
      p = work();
    } catch (err) {
      return Promise.reject(err);
    }
    const entry = { p, at: t };
    this.entries.set(key, entry);
    p.catch(() => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    });
    while (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!);
    return p;
  }

  has(key: string): boolean {
    const hit = this.entries.get(key);
    return !!hit && this.now() - hit.at <= this.ttlMs;
  }

  clear(): void {
    this.entries.clear();
  }
}
