import { describe, expect, it } from "vitest";
import { ErrorCode } from "./errors";
import { type Frame, FrameType, frame } from "./frames";
import { type Hello, encodeHello, encodeHelloAck, hash4FromHex } from "./payloads";
import {
  CallCache,
  CallIdAllocator,
  MsgIdCounter,
  ReceiverSession,
  SenderSession,
  callKey,
  isReplyTo,
  msgIdOwner,
  randomSession,
} from "./session";

const ours = { libHash: hash4FromHex("a1b2c3d4"), dictId: 1, dictHash: hash4FromHex("e05b4706") };
const hello: Hello = { ...ours, protocolId: 1, frameMax: 120 };
const helloFrame = (session: number, h: Hello = hello): Frame =>
  frame({ dir: 0, type: FrameType.HELLO, session, msgId: 0, payload: encodeHello(h) });
const stmt = (session: number, msgId = 1, seq = 0): Frame => frame({ dir: 0, type: FrameType.STMT, session, msgId, seq });

describe("message and call ids", () => {
  it("counts msgId 1 to 255 and wraps back to 1, never 0", () => {
    const c = new MsgIdCounter();
    const seen = Array.from({ length: 600 }, () => c.next());
    expect(seen.slice(0, 3)).toEqual([1, 2, 3]);
    expect(seen[254]).toBe(255);
    expect(seen[255]).toBe(1);
    expect(seen).not.toContain(0);
    expect(new MsgIdCounter(255).next()).toBe(1);
  });

  it("allocates call ids 0 to 255, wrapping", () => {
    const c = new CallIdAllocator();
    const ids = Array.from({ length: 258 }, () => c.next());
    expect(ids.slice(0, 2)).toEqual([0, 1]);
    expect(ids.slice(255)).toEqual([255, 0, 1]);
  });

  it("picks session bytes that are never 0 and differ on reset", () => {
    expect(randomSession(undefined, () => 0)).toBe(1);
    expect(randomSession(undefined, () => 0.9999)).toBe(255);
    let calls = 0;
    expect(randomSession(1, () => (calls++ === 0 ? 0 : 0.5))).not.toBe(1);
    for (let i = 0; i < 1000; i++) expect(randomSession()).toBeGreaterThan(0);
  });
});

describe("reply matching (type and dir)", () => {
  it("says which counter a frame's msgId belongs to", () => {
    expect(msgIdOwner({ type: FrameType.ACK, msgId: 4 })).toBe("local");
    expect(msgIdOwner({ type: FrameType.NACK, msgId: 4 })).toBe("local");
    expect(msgIdOwner({ type: FrameType.RPC_RESULT, msgId: 4 })).toBe("local");
    expect(msgIdOwner({ type: FrameType.STMT, msgId: 4 })).toBe("remote");
    expect(msgIdOwner({ type: FrameType.RPC_CALL, msgId: 4 })).toBe("remote");
    expect(msgIdOwner({ type: FrameType.HELLO_ACK, msgId: 0 })).toBe("hello");
    expect(msgIdOwner({ type: FrameType.ERROR, msgId: 4 })).toBe("either");
  });

  it("matches an ACK to our message only when it comes from the peer", () => {
    // The receiver (dir 1) sent ACTION msgId 7; the sender acknowledges with dir 0.
    const ack = { type: FrameType.ACK, dir: 0 as const, msgId: 7 };
    expect(isReplyTo(ack, 1, 7, [FrameType.ACK])).toBe(true);
    expect(isReplyTo(ack, 1, 8, [FrameType.ACK])).toBe(false);
    // Our own ACK echoed back by the room is not a reply to us.
    expect(isReplyTo({ ...ack, dir: 1 }, 1, 7, [FrameType.ACK])).toBe(false);
    // An RPC_RESULT answers an RPC_CALL; an ACK of the same msgId does not count as one.
    expect(isReplyTo(ack, 1, 7, [FrameType.RPC_RESULT])).toBe(false);
  });
});

describe("ReceiverSession", () => {
  it("accepts only HELLO before it has a session, then adopts it (late start syncs on the next HELLO)", () => {
    const r = new ReceiverSession(ours);
    expect(r.handle(stmt(42))).toEqual({ kind: "drop", reason: "no-session" });
    const d = r.handle(helloFrame(42));
    expect(d).toEqual({ kind: "hello", ack: { ...hello, ok: true }, reset: false, mismatch: null });
    expect(r.session).toBe(42);
    expect(r.handle(stmt(42))).toEqual({ kind: "accept" });
  });

  it("treats a HELLO with a new session as a sender reset", () => {
    const r = new ReceiverSession(ours, 42);
    expect(r.handle(stmt(42))).toEqual({ kind: "accept" });
    const d = r.handle(helloFrame(77));
    expect(d.kind === "hello" && d.reset).toBe(true);
    expect(r.session).toBe(77);
    expect(r.handle(stmt(42))).toEqual({ kind: "drop", reason: "other-session" });
    expect(r.handle(stmt(77))).toEqual({ kind: "accept" });
  });

  it("re-acknowledges a repeated HELLO for the same session without resetting", () => {
    const r = new ReceiverSession(ours, 42);
    const d = r.handle(helloFrame(42));
    expect(d.kind === "hello" && !d.reset && d.ack.ok).toBe(true);
  });

  it("answers ok = 0 and keeps its session on a library or dictionary mismatch", () => {
    const r = new ReceiverSession(ours, 42);
    const d = r.handle(helloFrame(99, { ...hello, dictHash: hash4FromHex("00000000") }));
    expect(d).toMatchObject({ kind: "hello", ack: { ok: false }, mismatch: ErrorCode.DICTIONARY_MISMATCH });
    expect(r.session).toBe(42);
  });

  it("keeps accepting after a reload with the persisted session", () => {
    expect(new ReceiverSession(ours, 42).handle(stmt(42))).toEqual({ kind: "accept" });
  });

  it("drops its own echo and malformed HELLOs", () => {
    const r = new ReceiverSession(ours, 42);
    expect(r.handle(frame({ dir: 1, type: FrameType.ACK, session: 42, msgId: 1 }))).toEqual({ kind: "drop", reason: "echo" });
    expect(r.handle(frame({ dir: 0, type: FrameType.HELLO, session: 42, msgId: 0, payload: new Uint8Array(3) }))).toEqual({ kind: "drop", reason: "bad-hello" });
  });
});

describe("SenderSession", () => {
  const ack = (session: number, ok: boolean) =>
    frame({ dir: 1, type: FrameType.HELLO_ACK, session, msgId: 0, payload: encodeHelloAck({ ...hello, ok }) });

  it("needs HELLO until a matching HELLO_ACK ok = 1, then stops", () => {
    const s = new SenderSession();
    expect(s.needsHello).toBe(true);
    expect(s.handle(ack(s.session === 1 ? 2 : 1, true))).toEqual({ kind: "drop", reason: "other-session" });
    expect(s.needsHello).toBe(true);
    expect(s.handle(ack(s.session, true))).toEqual({ kind: "synced" });
    expect(s.needsHello).toBe(false);
  });

  it("blocks on HELLO_ACK ok = 0", () => {
    const s = new SenderSession();
    expect(s.handle(ack(s.session, false))).toEqual({ kind: "version-mismatch" });
    expect(s.blocked).toBe(true);
    expect(s.needsHello).toBe(false);
  });

  it("starts a new session on reset and needs HELLO again", () => {
    const s = new SenderSession();
    const before = s.session;
    s.handle(ack(before, true));
    s.reset();
    expect(s.session).not.toBe(before);
    expect(s.needsHello).toBe(true);
    expect(s.handle(frame({ dir: 1, type: FrameType.ACK, session: before, msgId: 1 }))).toEqual({ kind: "drop", reason: "other-session" });
  });

  it("counts any receiver frame in its session as proof of sync (a lost HELLO_ACK)", () => {
    const s = new SenderSession();
    expect(s.handle(frame({ dir: 1, type: FrameType.ACK, session: s.session, msgId: 1 }))).toEqual({ kind: "accept" });
    expect(s.needsHello).toBe(false);
  });

  it("drops its own echo", () => {
    const s = new SenderSession();
    expect(s.handle(stmt(s.session))).toEqual({ kind: "drop", reason: "echo" });
  });
});

describe("duplicate RPC_CALL", () => {
  it("executes once per (session, msgId, callId), even while the first run is pending", async () => {
    const cache = new CallCache<{ id: string }>();
    let runs = 0;
    const work = () => new Promise<{ id: string }>((resolve) => setTimeout(() => resolve({ id: `H-00${42 + runs++}` }), 5));
    const key = callKey(42, 3, 0);
    const [a, b] = await Promise.all([cache.run(key, work), cache.run(key, work)]);
    const c = await cache.run(key, work);
    expect(runs).toBe(1);
    expect(a).toBe(b);
    expect(c).toBe(a);
    await cache.run(callKey(42, 4, 1), work);
    expect(runs).toBe(2);
  });

  it("forgets the oldest keys past its capacity", async () => {
    const cache = new CallCache<number>(2);
    await cache.run("a", async () => 1);
    await cache.run("b", async () => 2);
    await cache.run("c", async () => 3);
    expect(cache.has("a")).toBe(false);
    expect(cache.has("c")).toBe(true);
  });
});
