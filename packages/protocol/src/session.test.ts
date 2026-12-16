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
  randomAddress,
  randomNonce,
  randomSession,
} from "./session";

const ours = { libHash: hash4FromHex("a1b2c3d4"), dictId: 1, dictHash: hash4FromHex("e05b4706") };
const hello: Hello = { ...ours, protocolId: 1, frameMax: 120, phones: 1 };
const NONCE = hash4FromHex("00c0ffee");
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
    expect(d).toEqual({ kind: "hello", ack: { ...hello, ok: true, nonce: new Uint8Array(4) }, reset: false, mismatch: null });
    expect(r.session).toBe(42);
    expect(r.handle(stmt(42))).toEqual({ kind: "accept" });
  });

  it("treats a confirmed HELLO with a new session as a sender reset", () => {
    const r = new ReceiverSession(ours, 42);
    expect(r.handle(stmt(42))).toEqual({ kind: "accept" });
    // One HELLO for a new session is not enough: its session byte may be a corrupted one.
    expect(r.handle(helloFrame(77))).toEqual({ kind: "drop", reason: "unconfirmed-hello" });
    expect(r.session).toBe(42);
    const d = r.handle(helloFrame(77));
    expect(d.kind === "hello" && d.reset).toBe(true);
    expect(r.session).toBe(77);
    expect(r.handle(stmt(42))).toEqual({ kind: "drop", reason: "other-session" });
    expect(r.handle(stmt(77))).toEqual({ kind: "accept" });
  });

  it("adopts a new session when the frame after its HELLO carries it", () => {
    const r = new ReceiverSession(ours, 42);
    r.handle(helloFrame(77));
    expect(r.handle(stmt(77))).toMatchObject({ kind: "adopted", ack: { ok: true } });
    expect(r.session).toBe(77);
  });

  it("keeps its session when a HELLO's session byte was corrupted", () => {
    const r = new ReceiverSession(ours, 42);
    expect(r.handle(helloFrame(13))).toEqual({ kind: "drop", reason: "unconfirmed-hello" });
    expect(r.handle(stmt(42))).toEqual({ kind: "accept" });
    expect(r.handle(stmt(42, 1, 1))).toEqual({ kind: "accept" });
    expect(r.session).toBe(42);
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

  it("takes frames for every phone and for its own address, and drops another phone's (A18)", () => {
    const r = new ReceiverSession(ours, 42, { address: 7, nonce: NONCE });
    expect(r.handle({ ...stmt(42), peer: 0 })).toEqual({ kind: "accept" });
    expect(r.handle({ ...stmt(42), peer: 7 })).toEqual({ kind: "accept" });
    expect(r.handle({ ...stmt(42), peer: 8 })).toEqual({ kind: "drop", reason: "other-peer" });
    expect(r.handle({ ...helloFrame(50), peer: 8 })).toEqual({ kind: "drop", reason: "other-peer" });
    expect(r.session).toBe(42);
  });

  it("answers HELLO with its nonce", () => {
    const r = new ReceiverSession(ours, null, { address: 7, nonce: NONCE });
    expect(r.handle(helloFrame(9))).toMatchObject({ kind: "hello", ack: { ok: true, nonce: NONCE } });
  });
});

describe("phone addresses", () => {
  it("are 1-254, never the one being left", () => {
    let i = 0;
    const steps = [0, 0.999999, 0.5];
    const rand = () => steps[i++ % steps.length]!;
    expect(randomAddress(undefined, () => 0)).toBe(1);
    expect(randomAddress(undefined, () => 0.999999)).toBe(254);
    expect(randomAddress(1, rand)).toBe(254);
    expect(randomNonce(() => 0.5)).toEqual(new Uint8Array([128, 128, 128, 128]));
  });
});

describe("SenderSession", () => {
  const ack = (session: number, ok: boolean, peer = 1, nonce = NONCE) =>
    frame({ dir: 1, type: FrameType.HELLO_ACK, session, msgId: 0, peer, payload: encodeHelloAck({ ...hello, ok, nonce }) });

  it("needs HELLO until a matching HELLO_ACK ok = 1, then stops", () => {
    const s = new SenderSession();
    expect(s.needsHello).toBe(true);
    expect(s.handle(ack(s.session === 1 ? 2 : 1, true))).toEqual({ kind: "drop", reason: "other-session" });
    expect(s.needsHello).toBe(true);
    expect(s.handle(ack(s.session, true))).toEqual({ kind: "synced", peer: 1, joined: true });
    expect(s.needsHello).toBe(false);
    expect(s.handle(ack(s.session, true))).toEqual({ kind: "synced", peer: 1, joined: false });
  });

  it("keeps a roster of phones and asks a second phone on a taken address to move (A18)", () => {
    const s = new SenderSession();
    s.handle(ack(s.session, true, 5));
    s.handle(ack(s.session, true, 9, hash4FromHex("99999999")));
    expect(s.present().sort()).toEqual([5, 9]);
    const clash = s.handle(ack(s.session, true, 5, hash4FromHex("12345678")));
    expect(clash).toEqual({ kind: "address-taken", peer: 5, nonce: hash4FromHex("12345678") });
    expect(s.roster.get(5)!.nonce).toEqual(NONCE);
    // A phone first heard through its ACK joins without a nonce; its HELLO_ACK fills it in.
    expect(s.handle(frame({ dir: 1, type: FrameType.ACK, session: s.session, msgId: 1, peer: 30 }))).toEqual({ kind: "accept", peer: 30, joined: true });
    expect(s.handle(ack(s.session, true, 30))).toEqual({ kind: "synced", peer: 30, joined: false });
  });

  it("stops waiting for a phone after two unanswered messages, until it is heard again", () => {
    const s = new SenderSession();
    s.handle(ack(s.session, true, 5));
    s.missed(5);
    expect(s.present()).toEqual([5]);
    s.missed(5);
    expect(s.present()).toEqual([]);
    s.handle(frame({ dir: 1, type: FrameType.ACK, session: s.session, msgId: 1, peer: 5 }));
    expect(s.present()).toEqual([5]);
  });

  it("blocks on HELLO_ACK ok = 0", () => {
    const s = new SenderSession();
    expect(s.handle(ack(s.session, false))).toEqual({ kind: "version-mismatch", peer: 1 });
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
    expect(s.roster.size).toBe(0);
    expect(s.handle(frame({ dir: 1, type: FrameType.ACK, session: before, msgId: 1 }))).toEqual({ kind: "drop", reason: "other-session" });
  });

  it("counts any receiver frame in its session as proof of sync (a lost HELLO_ACK)", () => {
    const s = new SenderSession();
    expect(s.handle(frame({ dir: 1, type: FrameType.ACK, session: s.session, msgId: 1 }))).toEqual({ kind: "accept", peer: 1, joined: true });
    expect(s.needsHello).toBe(false);
  });

  it("drops its own echo", () => {
    const s = new SenderSession();
    expect(s.handle(stmt(s.session))).toEqual({ kind: "drop", reason: "echo" });
  });
});

describe("duplicate RPC_CALL", () => {
  it("executes once per (session, peer, msgId, callId), even while the first run is pending", async () => {
    const cache = new CallCache<{ id: string }>();
    let runs = 0;
    const work = () => new Promise<{ id: string }>((resolve) => setTimeout(() => resolve({ id: `H-00${42 + runs++}` }), 5));
    const key = callKey(42, 1, 3, 0);
    expect(key).toBe("42:1:3:0");
    const [a, b] = await Promise.all([cache.run(key, work), cache.run(key, work)]);
    const c = await cache.run(key, work);
    expect(runs).toBe(1);
    expect(a).toBe(b);
    expect(c).toBe(a);
    await cache.run(callKey(42, 1, 4, 1), work);
    expect(runs).toBe(2);
    await cache.run(callKey(42, 2, 3, 0), work); // another phone's first call
    expect(runs).toBe(3);
  });

  it("forgets the oldest keys past its capacity", async () => {
    const cache = new CallCache<number>(2);
    await cache.run("a", async () => 1);
    await cache.run("b", async () => 2);
    await cache.run("c", async () => 3);
    expect(cache.has("a")).toBe(false);
    expect(cache.has("c")).toBe(true);
  });
  it("forgets a call that failed, so its retry runs again", async () => {
    const cache = new CallCache<number>();
    let runs = 0;
    await expect(cache.run("k", async () => { runs++; throw new Error("network"); })).rejects.toThrow("network");
    await expect(cache.run("k", async () => ++runs)).resolves.toBe(2);
    expect(runs).toBe(2);
  });

  it("forgets keys older than its time limit", async () => {
    let t = 0;
    const cache = new CallCache<number>(512, 1000, () => t);
    let runs = 0;
    await cache.run("k", async () => ++runs);
    t = 999;
    await cache.run("k", async () => ++runs);
    expect(runs).toBe(1);
    t = 1001;
    expect(cache.has("k")).toBe(false);
    await cache.run("k", async () => ++runs);
    expect(runs).toBe(2);
  });
});

describe("counters restored after a reload", () => {
  it("continue from the saved values", () => {
    const m = new MsgIdCounter(254);
    expect([m.next(), m.next(), m.next()]).toEqual([255, 1, 2]);
    const c = new CallIdAllocator(255);
    expect(c.next()).toBe(0);
    expect(c.current).toBe(0);
  });
});
