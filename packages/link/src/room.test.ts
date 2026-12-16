// A18: many phones on one channel.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { statementsOf } from "./harness";
import { applyMessage } from "./program";
import { createRoom } from "./room";

const corpus = (name: string) => readFileSync(new URL(`../../../corpus/programs/${name}.oui`, import.meta.url), "utf8");
const FIRST = statementsOf(corpus("spec-first-screen"));
const CLINICS = statementsOf(corpus("spec-clinics-patch"));

/** The texts of each message in the order they went out, to rebuild what a phone should hold. */
function recordSends(room: ReturnType<typeof createRoom>) {
  const order = new Map<number, string[]>();
  room.sender.events.on("statementSent", (e) => {
    const all = [...FIRST, ...CLINICS];
    if (!order.has(e.msgId)) order.set(e.msgId, []);
    order.get(e.msgId)!.push(all.find((s) => s.name === e.name && (e.msgId === 1 ? FIRST.includes(s) : CLINICS.includes(s)))!.text);
  });
  return order;
}

describe("many phones (A18)", () => {
  it("delivers one program to three phones and is done only when all three ACK", async () => {
    const room = createRoom({ phones: 3 });
    const order = recordSends(room);
    await room.start();
    room.sender.rollCall();
    await room.run(60_000, () => room.sender.phones.length === 3);
    expect(room.sender.phones.sort((a, b) => a - b)).toEqual([10, 20, 30]);
    const msgId = await room.deliver(FIRST, { patch: false });
    const expected = applyMessage("", order.get(msgId)!, false);
    for (const p of room.phones) {
      expect(p.completions.find((c) => c.msgId === msgId)).toMatchObject({ missing: [] });
      expect(p.program.base).toBe(expected);
    }
    expect([...room.acks.get(msgId)!].sort((a, b) => a - b)).toEqual([10, 20, 30]);
    room.stop();
  });

  it("recovers every phone at 20% loss each, with one resend round serving all of them", async () => {
    for (const seed of [1, 2, 3]) {
      const room = createRoom({ phones: 3, seed, impairment: { loss: 0.2, reorder: 0, duplicate: 0 } });
      const order = recordSends(room);
      let nacks = 0;
      room.sender.events.on("nacked", () => nacks++);
      await room.start();
      // A roll call can be lost like any frame: call again until all three answer, as the
      // console's "Find phones" button does.
      for (let i = 0; i < 10 && room.sender.phones.length < 3; i++) {
        room.sender.rollCall();
        await room.run(20_000, () => room.sender.phones.length === 3);
      }
      const msgId = await room.deliver(FIRST, { patch: false });
      const expected = applyMessage("", order.get(msgId)!, false);
      for (const p of room.phones) {
        expect(p.completions.find((c) => c.msgId === msgId)?.missing, `seed ${seed}`).toEqual([]);
        expect(p.program.base).toBe(expected);
        // Frames are idempotent: a statement can arrive many times but applies once.
        for (const n of p.statementCounts.values()) expect(n).toBe(1);
      }
      expect(nacks).toBeGreaterThan(0);
      room.stop();
    }
  }, 60_000);

  it("sends a message to one phone that the others ignore", async () => {
    const room = createRoom({ phones: 3 });
    await room.start();
    room.sender.rollCall();
    await room.run(60_000, () => room.sender.phones.length === 3);
    await room.deliver(FIRST, { patch: false });
    const ignored: number[] = [];
    room.phones[0]!.receiver.events.on("frame", (e) => e.ignored === "other-peer" && ignored.push(e.frame.msgId));
    const msgId = await room.deliver(CLINICS, { patch: true, to: 20, waitFor: [1] });
    expect(room.phones[1]!.completions.some((c) => c.msgId === msgId)).toBe(true);
    expect(room.phones[0]!.completions.some((c) => c.msgId === msgId)).toBe(false);
    expect(room.phones[2]!.completions.some((c) => c.msgId === msgId)).toBe(false);
    expect(ignored.length).toBeGreaterThan(0);
    expect([...room.acks.get(msgId)!]).toEqual([20]);
    expect(room.phones[0]!.program.base).not.toBe(room.phones[1]!.program.base);
    room.stop();
  });

  it("keeps two phones' actions and tool calls apart, even with the same msgId", async () => {
    const room = createRoom({ phones: 2 });
    await room.start();
    room.sender.rollCall();
    await room.run(60_000, () => room.sender.phones.length === 2);
    const actions: Array<{ peer: number; msgId: number; payload: unknown }> = [];
    room.sender.events.on("action", (e) => actions.push(e));
    room.sender.events.on("rpcCall", (e) => room.sender.sendRpcResult(e.peer, e.msgId, e.callId, { ok: true, d: { from: e.peer, key: e.key } }));
    const [a, b] = room.phones;
    const sentA = a!.receiver.sendAction({ t: "Register", from: "A" });
    const sentB = b!.receiver.sendAction({ t: "Register", from: "B" });
    let doneA = false;
    let doneB = false;
    void sentA.then(() => (doneA = true));
    void sentB.then(() => (doneB = true));
    await room.run(120_000, () => doneA && doneB);
    expect(doneA && doneB).toBe(true);
    expect(actions.map((x) => [x.peer, x.msgId]).sort()).toEqual([[10, 1], [20, 1]]);
    const results: unknown[] = [];
    void a!.receiver.call("register_household", {}).then((r) => results.push(r));
    void b!.receiver.call("register_household", {}).then((r) => results.push(r));
    await room.run(180_000, () => results.length === 2);
    const s = room.sender.sessionByte;
    // The server's key, qualified by each phone's nonce (a later phone on the same address differs).
    const keyOf = (from: number) => (results as Array<{ d: { from: number; key: string } }>).find((r) => r.d.from === from)!.d.key;
    expect(keyOf(10)).toMatch(new RegExp(`^${s}:10:2:0:[0-9a-f]{8}$`));
    expect(keyOf(20)).toMatch(new RegExp(`^${s}:20:2:0:[0-9a-f]{8}$`));
    expect(keyOf(10).slice(-8)).not.toBe(keyOf(20).slice(-8));
    room.stop();
  }, 30_000);

  it("moves the newcomer when two phones pick the same address", async () => {
    const room = createRoom({ phones: 2, addresses: [42, 42] });
    const moved: number[] = [];
    room.phones[1]!.receiver.events.on("address", (e) => moved.push(e.address));
    room.phones[0]!.receiver.events.on("address", () => moved.push(-1));
    await room.start([0]);
    room.sender.rollCall();
    await room.run(60_000, () => room.sender.phones.length === 1);
    await room.phones[1]!.receiver.start();
    room.sender.rollCall();
    await room.run(120_000, () => room.sender.phones.length === 2);
    expect(moved).toHaveLength(1);
    expect(moved[0]).not.toBe(42);
    expect(room.sender.phones.sort((x, y) => x - y)).toEqual([42, moved[0]!].sort((x, y) => x - y));
    const msgId = await room.deliver(FIRST, { patch: false });
    for (const p of room.phones) expect(p.completions.find((c) => c.msgId === msgId)?.missing).toEqual([]);
    room.stop();
  });

  it("stops waiting for a phone that left, after two silent messages", async () => {
    const room = createRoom({ phones: 2 });
    await room.start();
    room.sender.rollCall();
    await room.run(60_000, () => room.sender.phones.length === 2);
    room.phones[1]!.receiver.stop();
    const silent: number[][] = [];
    room.sender.events.on("unanswered", (e) => e.peers.length && silent.push(e.peers));
    await room.deliver(FIRST, { patch: false, waitFor: [0] });
    await room.run(120_000);
    expect(room.sender.phones.sort((a, b) => a - b)).toEqual([10, 20]);
    await room.deliver(CLINICS, { patch: true, waitFor: [0] });
    await room.run(120_000);
    expect(room.sender.phones).toEqual([10]);
    expect(silent.flat().every((p) => p === 20)).toBe(true);
    // A third message no longer waits for it: one ACK closes the window at once.
    const start = room.clock.now();
    let ackedAt = 0;
    room.sender.events.on("acked", () => (ackedAt ||= room.clock.now()));
    const { msgId } = room.sender.send(CLINICS, { patch: true });
    let ended = 0;
    room.sender.events.on("ended", (e) => e.msgId === msgId && (ended = room.clock.now()));
    await room.run(120_000, () => ackedAt > 0);
    expect(ackedAt - ended).toBeLessThan(10_000);
    expect(ackedAt).toBeGreaterThan(start);
    room.stop();
  }, 30_000);

  it("leaves out a phone on another build and keeps serving the others", async () => {
    const room = createRoom({ phones: 2, identities: [undefined, { libHash: new Uint8Array([9, 9, 9, 9]) }] });
    const blocked: Array<{ peer: number; room: boolean }> = [];
    room.sender.events.on("blocked", (e) => blocked.push({ peer: e.peer, room: e.room }));
    await room.start();
    room.sender.rollCall();
    await room.run(60_000, () => room.sender.phones.length === 1 && blocked.length > 0);
    expect(room.sender.blocked).toBe(false);
    expect(room.sender.phones).toEqual([room.phones[0]!.receiver.address]);
    expect(blocked.some((b) => b.peer === room.phones[1]!.receiver.address)).toBe(true);
    room.stop();
  }, 30_000);
});