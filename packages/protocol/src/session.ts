// Sessions, message ids and call ids (SPEC §9 "Sessions, message ids and scheduling", A5).
// Pure state machines: they decide what a frame means and what to answer, and leave timing
// and transmission to the sender and receiver apps.

import { type Dir, type Frame, FrameType, RECEIVER_DIR, SENDER_DIR } from "./frames";
import { type Hello, type HelloAck, decodeHello, decodeHelloAck, helloMismatch } from "./payloads";
import type { ErrorCode } from "./errors";

/** A random session byte, never 0, and never `avoid` (the session being replaced on Reset). */
export function randomSession(avoid?: number, random: () => number = defaultRandom): number {
  for (;;) {
    const s = 1 + Math.floor(random() * 255);
    if (s !== avoid) return s;
  }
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
  private n = -1;
  next(): number {
    this.n = (this.n + 1) & 0xff;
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

export type Drop = { kind: "drop"; reason: "echo" | "no-session" | "other-session" | "bad-hello" };

// ---------------------------------------------------------------------------------------
// Receiver (phone)

export type ReceiverDecision =
  | Drop
  | { kind: "accept" }
  /** Answer with HELLO_ACK. `reset`: a new session replaced the old one ("New session"). */
  | { kind: "hello"; ack: HelloAck; reset: boolean; mismatch: ErrorCode | null };

export class ReceiverSession {
  private sessionByte: number | null;

  /**
   * `ours` is what this build can decode. `persisted` is the session saved with the base
   * program (SPEC §12), so a reloaded receiver keeps accepting frames without a new HELLO.
   */
  constructor(
    private readonly ours: Pick<Hello, "libHash" | "dictId" | "dictHash">,
    persisted: number | null = null,
  ) {
    this.sessionByte = persisted;
  }

  get session(): number | null {
    return this.sessionByte;
  }

  handle(f: Frame): ReceiverDecision {
    if (f.dir === RECEIVER_DIR) return { kind: "drop", reason: "echo" };
    if (f.type === FrameType.HELLO) {
      const hello = decodeHello(f.payload);
      if (!hello || f.session === 0) return { kind: "drop", reason: "bad-hello" };
      const mismatch = helloMismatch(hello, this.ours);
      if (mismatch !== null) return { kind: "hello", ack: { ...hello, ok: false }, reset: false, mismatch };
      const reset = this.sessionByte !== null && this.sessionByte !== f.session;
      this.sessionByte = f.session;
      return { kind: "hello", ack: { ...hello, ok: true }, reset, mismatch: null };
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
  | { kind: "accept" }
  | { kind: "synced" }
  /** HELLO_ACK ok = 0: show the blocking "different Cicada version" error, send nothing more. */
  | { kind: "version-mismatch" };

export class SenderSession {
  private sessionByte: number;
  private acked = false;
  private blockedFlag = false;
  readonly msgIds = new MsgIdCounter();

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
  }

  handle(f: Frame): SenderDecision {
    if (f.dir === SENDER_DIR) return { kind: "drop", reason: "echo" };
    if (f.session !== this.sessionByte) return { kind: "drop", reason: "other-session" };
    if (f.type === FrameType.HELLO_ACK) {
      const ack = decodeHelloAck(f.payload);
      if (!ack) return { kind: "drop", reason: "bad-hello" };
      if (!ack.ok) {
        this.blockedFlag = true;
        return { kind: "version-mismatch" };
      }
      this.acked = true;
      return { kind: "synced" };
    }
    // Any other frame from the receiver carrying our session proves it adopted the session,
    // so a lost HELLO_ACK does not keep HELLO going forever.
    if (!this.blockedFlag) this.acked = true;
    return { kind: "accept" };
  }
}

// ---------------------------------------------------------------------------------------
// RPC deduplication (SPEC §13): duplicate RPC_CALL frames run the tool once.

/** The server's call key: "<session>:<msgId>:<callId>" (A5, SPEC §8). */
export function callKey(session: number, msgId: number, callId: number): string {
  return `${session}:${msgId}:${callId}`;
}

/**
 * Remembers each call's result by key. A second call with the same key gets the first
 * call's promise, finished or not, so the work runs exactly once. Oldest keys are forgotten
 * past `capacity`; call ids wrap at 256, so a session never needs more.
 */
export class CallCache<T> {
  private entries = new Map<string, Promise<T>>();
  constructor(private readonly capacity = 512) {}

  run(key: string, work: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key);
    if (hit) return hit;
    const p = work();
    this.entries.set(key, p);
    if (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!);
    return p;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  clear(): void {
    this.entries.clear();
  }
}
