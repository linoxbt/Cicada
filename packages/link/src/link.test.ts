import { readFileSync } from "node:fs";
import { type Frame, FrameType, RECEIVER_DIR, encodeFrame, frame } from "@cicada/protocol";
import { describe, expect, it } from "vitest";
import { CopyCounter } from "./copies";
import { createHarness, statementsOf, TEST_IDENTITY } from "./harness";
import { applyMessage } from "./program";
import { encodeHello } from "@cicada/protocol";

/** A valid HELLO payload for the harness's identity. */
const helloPayload = (_h: unknown) => encodeHello({ ...TEST_IDENTITY, protocolId: 1, frameMax: 120, phones: 1 });
import { ReceiverLink, type ReturnCounters } from "./receiver";

const corpus = (name: string) => readFileSync(new URL(`../../../corpus/programs/${name}.oui`, import.meta.url), "utf8");
const FIRST = statementsOf(corpus("spec-first-screen"));
const CLINICS = statementsOf(corpus("spec-clinics-patch"));
const CHILDREN = statementsOf(corpus("spec-children-patch"));


describe("link over a clean channel", () => {
  it("delivers a full program with one ACK and no NACK", async () => {
    const h = createHarness();
    const sent: Array<{ seq: number; name: string }> = [];
    const acked: number[] = [];
    let verified: boolean | null = null;
    h.sender.events.on("statementSent", (e) => sent.push({ seq: e.seq, name: e.name }));
    h.sender.events.on("acked", (e) => acked.push(e.msgId));
    h.receiver.events.on("verified", (e) => (verified = e.ok));
    await h.start();
    const c = await h.deliver(FIRST, false);
    expect(c).toMatchObject({ missing: [], rounds: 0 });
    expect(sent[0]!.name).toBe("root"); // the root goes first
    const texts = sent.map((s) => FIRST.find((f) => f.name === s.name)!.text);
    expect(h.program.base).toBe(applyMessage("", texts, false));
    expect(verified).toBe(true);
    expect(acked).toEqual([c!.msgId]);
    expect(h.sender.synced).toBe(true);
    expect(h.receiver.sessionByte).toBe(h.sender.sessionByte);
    h.stop();
  });

  it("one corrupt frame with another msgId does not cut the screen short", async () => {
    const h = createHarness();
    await h.start();
    let injected = false;
    h.sender.events.on("statementSent", (e) => {
      if (injected || e.seq !== 2) return;
      injected = true;
      // As if a frame's msgId byte were damaged and CRC-8 still passed.
      h.toReceiver.inject(frame({ dir: 0, type: FrameType.STMT, session: h.sender.sessionByte, msgId: (e.msgId % 255) + 7, seq: 0, payload: new Uint8Array([1, 2, 3]) }));
    });
    const c = await h.deliver(FIRST, false);
    expect(injected).toBe(true);
    expect(c).toMatchObject({ missing: [] });
    expect(h.program.base.split("\n")).toHaveLength(FIRST.length);
    h.stop();
  });

  it("one corrupt HELLO does not wipe the screen", async () => {
    const h = createHarness();
    const sessions: boolean[] = [];
    h.receiver.events.on("session", (e) => sessions.push(e.reset));
    await h.start();
    await h.deliver(FIRST, false);
    const before = h.program.base;
    h.toReceiver.inject(frame({ dir: 0, type: FrameType.HELLO, session: (h.sender.sessionByte % 250) + 3, msgId: 0, payload: helloPayload(h) }));
    await h.deliver(CLINICS, true);
    expect(sessions).toEqual([false]);
    expect(h.program.base.length).toBeGreaterThan(before.length);
    h.stop();
  });

  it("stopping the sender settles a message still being sent", async () => {
    const h = createHarness();
    await h.start();
    const { sent } = h.sender.send(FIRST, { patch: false });
    await h.run(2_000);
    let settled = false;
    void sent.then(() => (settled = true));
    h.stop();
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(true);
  });

  it("applies patches on the committed base (first screen, clinics, children)", async () => {
    const h = createHarness();
    await h.start();
    const order = new Map<number, string[]>();
    h.sender.events.on("statementSent", (e) => {
      const list = order.get(e.msgId) ?? [];
      list.push(e.name);
      order.set(e.msgId, list);
    });
    const texts = (msgId: number, src: typeof FIRST) => order.get(msgId)!.map((n) => src.find((s) => s.name === n)!.text);
    const a = await h.deliver(FIRST, false);
    const b = await h.deliver(CLINICS, true);
    const c = await h.deliver(CHILDREN, true);
    let expected = applyMessage("", texts(a!.msgId, FIRST), false);
    expected = applyMessage(expected, texts(b!.msgId, CLINICS), true);
    expected = applyMessage(expected, texts(c!.msgId, CHILDREN), true);
    expect(h.program.base).toBe(expected);
    expect(h.program.base).toContain("fCh=");
    expect(h.program.base).toContain("cl=Table");
    h.stop();
  });

  it("repeats HELLO through the first message, then never again once the phone answers", async () => {
    const h = createHarness();
    const hellos: number[] = [0, 0];
    let message = 0;
    const sessions: boolean[] = [];
    h.receiver.events.on("session", (e) => sessions.push(e.reset));
    h.sender.events.on("frame", (e) => e.direction === "out" && e.frame.type === FrameType.HELLO && hellos[message]!++);
    await h.start();
    await h.deliver(FIRST, false);
    message = 1;
    await h.deliver(CLINICS, true);
    // Opening HELLO, one before every 4th statement, one before END.
    expect(hellos[0]).toBe(1 + Math.floor((FIRST.length - 1) / 4) + 1);
    expect(hellos[1]).toBe(0);
    expect(sessions).toEqual([false]); // repeats of the same session are not news
    h.stop();
  });

  it("a phone that missed the opening HELLO still gets the whole message", async () => {
    const h = createHarness();
    let first = true;
    h.toReceiver.drop = (f) => {
      if (f.type === FrameType.HELLO && first) return !(first = false);
      return false;
    };
    const order: string[] = [];
    h.sender.events.on("statementSent", (e) => order.push(e.name));
    await h.start();
    const c = await h.deliver(FIRST, false);
    expect(first).toBe(false); // the opening HELLO really was lost
    expect(c).toMatchObject({ missing: [] });
    const texts = order.slice(0, FIRST.length).map((n) => FIRST.find((f) => f.name === n)!.text);
    expect(h.program.base).toBe(applyMessage("", texts, false));
    expect(h.sender.synced).toBe(true);
    h.stop();
  });
});

describe("recovery", () => {
  it("re-requests a lost statement with one NACK round", async () => {
    const h = createHarness();
    let dropped = false;
    h.toReceiver.drop = (f) => {
      if (f.type === FrameType.STMT && f.seq === 3 && !dropped) return (dropped = true);
      return false;
    };
    const nacks: number[][] = [];
    h.receiver.events.on("nack", (e) => nacks.push(e.missing));
    await h.start();
    const c = await h.deliver(FIRST, false);
    expect(nacks).toEqual([[3]]);
    expect(c).toMatchObject({ missing: [], rounds: 1 });
    h.stop();
  });

  it("asks for a lost END with an empty NACK after 8 s", async () => {
    const h = createHarness();
    let dropped = false;
    h.toReceiver.drop = (f) => f.type === FrameType.END && !dropped && (dropped = true);
    const nacks: number[][] = [];
    h.receiver.events.on("nack", (e) => nacks.push(e.missing));
    await h.start();
    const c = await h.deliver(FIRST, false);
    expect(nacks).toEqual([[]]);
    expect(c!.missing).toEqual([]);
    h.stop();
  });

  it("completes in a room that swallows every END of normal length: repeats alternate the padded form (A19)", async () => {
    const h = createHarness();
    // Statement 0 and 5 are lost too, so without END the phone knows of a gap but not the count.
    const lost = new Set([0, 5]);
    h.toReceiver.drop = (f) => (f.type === FrameType.END && f.payload.length === 7) || (f.type === FrameType.STMT && lost.delete(f.seq));
    const nacks: number[][] = [];
    h.receiver.events.on("nack", (e) => nacks.push(e.missing));
    let acked = false;
    h.sender.events.on("acked", () => (acked = true));
    const order: string[] = []; // the laptop sends in priority order, not file order
    h.sender.events.on("statementSent", (e) => order.push(FIRST.find((x) => x.name === e.name)!.text));
    await h.start();
    const c = await h.deliver(FIRST, false);
    expect(c!.missing).toEqual([]);
    expect(acked).toBe(true);
    // The first NACK, made without END, already asks for the known gap below the highest statement.
    expect(nacks[0]).toEqual([0, 5]);
    expect(h.program.base).toBe(applyMessage("", order, false));
    h.stop();
  });

  it("answers a NACK heard twice with one resend round", async () => {
    const h = createHarness();
    let dropped = false;
    h.toReceiver.drop = (f) => f.type === FrameType.STMT && f.seq === 3 && !dropped && (dropped = true);
    h.toSender.twice = (f) => f.type === FrameType.NACK; // the laptop hears every NACK twice
    let resent = 0;
    h.sender.events.on("frame", (e) => {
      if (e.direction === "out" && e.frame.type === FrameType.STMT && e.frame.seq === 3) resent++;
    });
    await h.start();
    const c = await h.deliver(FIRST, false);
    expect(c).toMatchObject({ missing: [], rounds: 1 });
    expect(resent).toBe(2); // the first send and one resend, not two rounds
    h.stop();
  });

  it("stops resending a message once it is ACKed", async () => {
    const h = createHarness();
    await h.start();
    const c = await h.deliver(FIRST, false);
    // A NACK that arrives late, after the ACK, must not start a resend round.
    let resends = 0;
    h.sender.events.on("frame", (e) => {
      if (e.direction === "out" && e.frame.type === FrameType.STMT) resends++;
    });
    const late = frame({ dir: RECEIVER_DIR, type: FrameType.NACK, session: h.receiver.sessionByte!, msgId: c!.msgId, payload: new Uint8Array([0x08, 0x02]) }); // statements 3 and 9
    h.toSender.inject(late);
    await h.run(30_000);
    expect(resends).toBe(0);
    h.stop();
  });

  it("counts a round once the resend arrives, up to 3 rounds", async () => {
    const h = createHarness();
    const drops = new Map<number, number>();
    // seq 4 is lost on its first send and on the first two resend rounds (all copies).
    h.toReceiver.drop = (f) => {
      if (f.type !== FrameType.STMT || f.seq !== 4) return false;
      const n = (drops.get(f.seq) ?? 0) + 1;
      drops.set(f.seq, n);
      return n <= 1 + 1 + 2; // first send, round 1 (1 copy), round 2 (2 copies)
    };
    await h.start();
    const c = await h.deliver(FIRST, false);
    expect(c!.missing).toEqual([]);
    expect(drops.get(4)).toBe(7); // 4 lost, then round 3 sent 3 copies (rendered once)
    expect(h.statementCounts.get(`${c!.msgId}:4`)).toBe(1);
    h.stop();
  });

  it("asks again when its NACK is lost", async () => {
    const h = createHarness();
    let droppedStmt = false;
    let droppedNack = false;
    h.toReceiver.drop = (f) => f.type === FrameType.STMT && f.seq === 1 && !droppedStmt && (droppedStmt = true);
    h.toSender.drop = (f) => f.type === FrameType.NACK && !droppedNack && (droppedNack = true);
    const rounds: number[] = [];
    h.receiver.events.on("nack", (e) => rounds.push(e.round));
    await h.start();
    const c = await h.deliver(FIRST, false);
    expect(rounds).toEqual([1, 1]); // the lost NACK did not use up a round
    expect(c!.missing).toEqual([]);
    h.stop();
  });

  it("resends the whole message when the receiver missed HELLO", async () => {
    const h = createHarness();
    let dropped = false;
    h.toReceiver.drop = (f) => f.type === FrameType.HELLO && !dropped && (dropped = true);
    await h.start();
    const c = await h.deliver(FIRST, false);
    expect(c!.missing).toEqual([]);
    expect(h.sender.synced).toBe(true);
    h.stop();
  });

  it("gives up on a statement that never arrives and keeps what did", async () => {
    const h = createHarness();
    h.toReceiver.drop = (f) => f.type === FrameType.STMT && f.seq === 2;
    let nacks = 0;
    h.receiver.events.on("nack", () => nacks++);
    await h.start();
    const c = await h.deliver(FIRST, false);
    // Every resend of seq 2 is lost, so no round is ever answered; it stops after 5 unanswered NACKs.
    expect(c).toMatchObject({ missing: [2], rounds: 0 });
    expect(nacks).toBe(6);
    expect(h.program.base).toContain("root=Stack");
    expect(h.program.base.split("\n")).toHaveLength(FIRST.length - 1);
    h.stop();
  });

  it("re-ACKs a repeated END when its ACK was lost", async () => {
    const h = createHarness();
    let dropped = false;
    h.toSender.drop = (f) => f.type === FrameType.ACK && !dropped && (dropped = true);
    const unanswered: number[] = [];
    h.sender.events.on("unanswered", (e) => unanswered.push(e.msgId));
    await h.start();
    const c = await h.deliver(FIRST, false);
    expect(c!.missing).toEqual([]);
    expect(unanswered).toEqual([c!.msgId]); // the sender just moves on; nothing breaks
    const next = await h.deliver(CLINICS, true);
    expect(next!.missing).toEqual([]);
    h.stop();
  });

  it("never renders a statement twice under duplication and reordering", async () => {
    const h = createHarness({ seed: 7, impairment: { loss: 0, reorder: 0.3, duplicate: 0.5 } });
    await h.start();
    await h.deliver(FIRST, false);
    await h.deliver(CLINICS, true);
    expect(Math.max(...h.statementCounts.values())).toBe(1);
    h.stop();
  });
});

describe("a room that loses one exact sound every time (A16)", () => {
  /** Drops every frame whose bytes equal the first one `pick` chooses: the same sound, the same loss. */
  const deafTo = (h: ReturnType<typeof createHarness>, pick: (f: Frame) => boolean) => {
    let bad: string | null = null;
    let drops = 0;
    h.toReceiver.drop = (f) => {
      const key = encodeFrame(f, 120).join(",");
      if (bad === null && pick(f)) bad = key;
      if (key !== bad) return false;
      drops++;
      return true;
    };
    return () => drops;
  };

  it("gets a statement through by resending it in the other encoding", async () => {
    const h = createHarness();
    const drops = deafTo(h, (f) => f.type === FrameType.STMT && f.seq === 3);
    const codecs: number[] = [];
    h.sender.events.on("frame", (e) => {
      if (e.direction === "out" && e.frame.type === FrameType.STMT && e.frame.seq === 3) codecs.push(e.frame.codec);
    });
    await h.start();
    const c = await h.deliver(FIRST, false);
    expect(c).toMatchObject({ missing: [], rounds: 1 });
    expect(drops()).toBe(1);
    expect(new Set(codecs).size).toBe(2); // codec A first, raw on the resend
    h.stop();
  });

  it("gets END through by numbering its copies", async () => {
    const h = createHarness();
    const drops = deafTo(h, (f) => f.type === FrameType.END);
    const endSeqs: number[] = [];
    h.sender.events.on("frame", (e) => {
      if (e.direction === "out" && e.frame.type === FrameType.END) endSeqs.push(e.frame.seq);
    });
    await h.start();
    const c = await h.deliver(FIRST, false);
    expect(c!.missing).toEqual([]);
    expect(drops()).toBe(1);
    expect(endSeqs.slice(0, 2)).toEqual([0, 1]);
    expect(h.program.base).not.toBe("");
    h.stop();
  });

  it("numbers copies per control frame, and never touches a statement's seq", () => {
    const copies = new CopyCounter();
    const end = frame({ dir: 0, type: FrameType.END, session: 7, msgId: 2, payload: new Uint8Array(6) });
    expect([0, 1, 2].map(() => copies.stamp(end).seq)).toEqual([0, 1, 2]);
    expect(copies.stamp({ ...end, msgId: 3 }).seq).toBe(0); // another message starts again
    const stmt = { ...end, type: FrameType.STMT, seq: 5 };
    expect([copies.stamp(stmt).seq, copies.stamp(stmt).seq]).toEqual([5, 5]);
  });
});

describe("sessions", () => {
  it("a sender reset makes the receiver drop its program and adopt the new session", async () => {
    const h = createHarness();
    const sessions: Array<{ session: number; reset: boolean }> = [];
    h.receiver.events.on("session", (e) => sessions.push(e));
    await h.start();
    await h.deliver(FIRST, false);
    const old = h.sender.sessionByte;
    h.sender.reset();
    expect(h.sender.sessionByte).not.toBe(old);
    await h.deliver(CHILDREN, false);
    expect(sessions.map((s) => s.reset)).toEqual([false, true]);
    expect(h.program.base).not.toContain("hdr=");
    h.stop();
  });

  it("blocks the sender when the receiver runs a different version", async () => {
    const h = createHarness({ receiverIdentity: { ...TEST_IDENTITY, libHash: new Uint8Array([9, 9, 9, 9]) } });
    const blocked: number[] = [];
    h.sender.events.on("blocked", (e) => blocked.push(e.session));
    await h.start();
    h.sender.send(FIRST, { patch: false });
    await h.run(120_000); // the phone can only refuse once the first message ends
    expect(blocked).toHaveLength(1);
    expect(h.sender.blocked).toBe(true);
    expect(h.completions).toHaveLength(0);
    let more = 0;
    h.sender.events.on("frame", (e) => e.direction === "out" && more++);
    h.sender.send(CLINICS, { patch: true });
    await h.run(60_000);
    expect(more).toBe(0);
    h.stop();
  });
});

describe("return path", () => {
  it("an ACTION is delivered once and confirmed, even when the first ACK is lost", async () => {
    const h = createHarness();
    const actions: unknown[] = [];
    h.sender.events.on("action", (e) => actions.push(e.payload));
    let droppedAck = false;
    h.toReceiver.drop = (f) => f.type === FrameType.ACK && f.dir === 0 && !droppedAck && (droppedAck = true);
    await h.start();
    await h.deliver(FIRST, false);
    let done = false;
    void h.receiver.sendAction({ t: "c", m: "Registered household", c: { need: "food" } }).then(() => (done = true));
    await h.run(60_000, () => done);
    expect(done).toBe(true);
    expect(actions).toEqual([{ t: "c", m: "Registered household", c: { need: "food" } }]);
    h.stop();
  });

  it("a tool call runs once and its result is resent when lost", async () => {
    const h = createHarness();
    const calls: Array<{ name: string; key: string }> = [];
    h.sender.events.on("rpcCall", (e) => {
      calls.push({ name: e.name, key: e.key });
      h.sender.sendRpcResult(e.peer, e.msgId, e.callId, { ok: true, d: { id: "H-0042" } });
    });
    let droppedResult = false;
    h.toReceiver.drop = (f) => f.type === FrameType.RPC_RESULT && !droppedResult && (droppedResult = true);
    await h.start();
    await h.deliver(FIRST, false);
    let result: unknown;
    void h.receiver.call("register_household", { name: "Ada", size: "3" }).then((r) => (result = r));
    await h.run(60_000, () => result !== undefined);
    expect(result).toEqual({ ok: true, d: { id: "H-0042" } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.name).toBe("register_household");
    h.stop();
  });

  describe("after the phone reloads", () => {
    // The laptop still remembers the phone's earlier msgIds; the reloaded phone must not reuse them.
    const reload = async (h: ReturnType<typeof createHarness>, counters: ReturnCounters | null) => {
      h.receiver.stop();
      const phone = new ReceiverLink({
        transport: h.toReceiver,
        identity: TEST_IDENTITY,
        persistedSession: h.sender.sessionByte,
        address: 1,
        nonce: new Uint8Array([1, 2, 3, 4]),
        counters,
        clock: h.clock,
      });
      await phone.start();
      return phone;
    };
    const setup = async () => {
      const h = createHarness();
      const calls: string[] = [];
      const actions: unknown[] = [];
      h.sender.events.on("rpcCall", (e) => {
        const name = (e.args as { name: string }).name;
        calls.push(name);
        h.sender.sendRpcResult(e.peer, e.msgId, e.callId, { ok: true, d: { name } });
      });
      h.sender.events.on("action", (e) => actions.push(e.payload));
      await h.start();
      await h.deliver(FIRST, false);
      let r: unknown;
      void h.receiver.call("register_household", { name: "Amina" }).then((x) => (r = x));
      await h.run(60_000, () => r !== undefined);
      let acked = false;
      void h.receiver.sendAction({ t: "c", m: "first" }).then(() => (acked = true));
      await h.run(60_000, () => acked);
      return { h, calls, actions };
    };
    const callAndAct = async (h: ReturnType<typeof createHarness>, phone: ReceiverLink) => {
      let r: unknown;
      void phone.call("register_household", { name: "Bob" }).then((x) => (r = x));
      await h.run(60_000, () => r !== undefined);
      let acked = false;
      void phone.sendAction({ t: "c", m: "second" }).then(() => (acked = true));
      await h.run(60_000, () => acked);
      return r;
    };

    it("a new tap with the saved counters runs, and is not taken for a retry", async () => {
      const { h, calls, actions } = await setup();
      const phone = await reload(h, h.receiver.counters);
      expect(await callAndAct(h, phone)).toEqual({ ok: true, d: { name: "Bob" } });
      expect(calls).toEqual(["Amina", "Bob"]);
      expect(actions).toEqual([{ t: "c", m: "first" }, { t: "c", m: "second" }]);
      phone.stop();
      h.stop();
    });

    it("without saved counters, an old id is forgotten after two minutes", async () => {
      const { h, calls, actions } = await setup();
      await h.run(121_000);
      const phone = await reload(h, null);
      expect(await callAndAct(h, phone)).toEqual({ ok: true, d: { name: "Bob" } });
      expect(calls).toEqual(["Amina", "Bob"]);
      expect(actions).toHaveLength(2);
      phone.stop();
      h.stop();
    });
  });

  it("return traffic waits while a message is arriving", async () => {
    const h = createHarness();
    await h.start();
    await h.deliver(FIRST, false);
    h.sender.events.on("rpcCall", (e) => h.sender.sendRpcResult(e.peer, e.msgId, e.callId, { ok: true, d: [] }));
    const { msgId } = h.sender.send(CLINICS, { patch: true });
    // Let the patch start, then ask for a tool call while it is still arriving.
    await h.run(1_500);
    let endAt = Number.POSITIVE_INFINITY;
    let callAt = Number.POSITIVE_INFINITY;
    h.receiver.events.on("frame", (e) => {
      if (e.direction === "in" && e.frame.type === FrameType.END && e.frame.msgId === msgId) endAt = Math.min(endAt, e.at);
      if (e.direction === "out" && e.frame.type === FrameType.RPC_CALL && e.frame.dir === RECEIVER_DIR) callAt = Math.min(callAt, e.at);
    });
    let result: unknown;
    void h.receiver.call("list_clinics", { need: "food" }).then((r) => (result = r));
    await h.run(120_000, () => result !== undefined);
    expect(result).toEqual({ ok: true, d: [] });
    expect(callAt).toBeGreaterThan(endAt);
    h.stop();
  });

  it("a tool call fails after its retries when the sender never answers", async () => {
    const h = createHarness();
    await h.start();
    await h.deliver(FIRST, false);
    let error: Error | null = null;
    void h.receiver.call("list_clinics", {}).catch((e: Error) => (error = e));
    await h.run(120_000, () => error !== null);
    expect(error).not.toBeNull();
    h.stop();
  });
});

