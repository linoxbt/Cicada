import { readFileSync } from "node:fs";
import { ReceiverLink, ReceiverProgram, SenderLink, applyMessage } from "@cicada/link";
import { TEST_IDENTITY, seeded, statementsOf } from "@cicada/link/harness";
import { FrameType, RECEIVER_DIR, SENDER_DIR, decodeFrame, encodeFrame, frame } from "@cicada/protocol";
import { VirtualClock } from "@cicada/transport";
import type { GgwaveModule } from "ggwave";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { SharedAir } from "./air";
import { AudioTransport } from "./audio-transport";
import { DEFAULT_AUDIO_CONFIG } from "./config";
import { loadGgwave } from "./modem";
import { protocolId } from "./protocols";

const corpus = (name: string) => readFileSync(new URL(`../../../corpus/programs/${name}.oui`, import.meta.url), "utf8");

let gg: GgwaveModule;
beforeAll(async () => {
  gg = await loadGgwave();
});

const live: AudioTransport[] = [];
afterEach(() => {
  // A failed test must not leave ggwave instances behind: the module allows only 4.
  for (const t of live.splice(0)) t.stop();
});

function pair(clock: VirtualClock) {
  const air = new SharedAir({ clock });
  const config = DEFAULT_AUDIO_CONFIG;
  const laptop = new AudioTransport({ io: air.device("laptop"), config, clock, ggwave: gg });
  const phone = new AudioTransport({ io: air.device("phone"), config, clock, ggwave: gg });
  live.push(laptop, phone);
  return { air, laptop, phone };
}

describe("AudioTransport over a perfect wire", () => {
  it("carries a frame from one side to the other, and the sender hears its own echo", async () => {
    const clock = new VirtualClock();
    const { laptop, phone } = pair(clock);
    await laptop.start();
    await phone.start();
    const heard: { side: string; bytes: Uint8Array }[] = [];
    laptop.onFrame((b) => heard.push({ side: "laptop", bytes: b }));
    phone.onFrame((b) => heard.push({ side: "phone", bytes: b }));
    const bytes = encodeFrame(frame({ type: FrameType.ACK, dir: RECEIVER_DIR, session: 9, msgId: 3 }));
    let done = false;
    void laptop.send(bytes).then(() => (done = true));
    await clock.runUntil(10_000, () => heard.length === 2);
    // ggwave decodes a frame once its end marker is in, a little before the trailing samples play.
    await clock.advance(1000);
    expect(done).toBe(true);
    expect(heard.map((h) => h.side).sort()).toEqual(["laptop", "phone"]);
    for (const h of heard) expect(decodeFrame(h.bytes, 120)).toMatchObject({ type: FrameType.ACK, msgId: 3 });
    expect(laptop.stats).toMatchObject({ framesSent: 1 });
    laptop.stop();
    phone.stop();
  });

  it("is busy while it plays, and the listener sees the other side's sound as busy", async () => {
    const clock = new VirtualClock();
    const { air, laptop, phone } = pair(clock);
    await laptop.start();
    await phone.start();
    const log: { side: string; busy: boolean; at: number }[] = [];
    laptop.onBusyChange((busy) => log.push({ side: "laptop", busy, at: clock.now() }));
    phone.onBusyChange((busy) => log.push({ side: "phone", busy, at: clock.now() }));
    await clock.advance(2000); // let the noise floors settle
    const bytes = encodeFrame(frame({ type: FrameType.STMT, dir: SENDER_DIR, session: 1, msgId: 1, payload: new Uint8Array(60).fill(7) }));
    void laptop.send(bytes);
    await clock.advance(20_000);
    const tx = air.transmissions[0]!;
    const laptopLog = log.filter((l) => l.side === "laptop");
    const phoneLog = log.filter((l) => l.side === "phone");
    // The laptop: busy exactly while it plays; its own echo never makes it busy afterwards.
    expect(laptopLog).toEqual([
      { side: "laptop", busy: true, at: tx.startMs },
      { side: "laptop", busy: false, at: tx.endMs },
    ]);
    // The phone: busy within a few chunks of the sound starting, idle shortly after it ends.
    expect(phoneLog).toHaveLength(2);
    expect(phoneLog[0]!.busy).toBe(true);
    expect(phoneLog[0]!.at - tx.startMs).toBeLessThan(150);
    expect(phoneLog[1]!.busy).toBe(false);
    expect(phoneLog[1]!.at - tx.endMs).toBeGreaterThan(0);
    expect(phoneLog[1]!.at - tx.endMs).toBeLessThan(400);
    laptop.stop();
    phone.stop();
  });

  it("refuses frames over its mtu, and sends before start()", async () => {
    const clock = new VirtualClock();
    const { laptop } = pair(clock);
    await expect(laptop.send(new Uint8Array(10))).rejects.toThrow(/not started/);
    await laptop.start();
    await expect(laptop.send(new Uint8Array(121))).rejects.toThrow(/exceeds mtu/);
    laptop.stop();
  });

  it("runs a whole message through the link engines, NACK-free, with the ACK coming back as sound", async () => {
    const clock = new VirtualClock();
    const { laptop, phone } = pair(clock);
    const random = seeded(7);
    const sender = new SenderLink({ transport: laptop, hello: { ...TEST_IDENTITY, protocolId: protocolId(laptop.config.protocol) }, clock, random });
    const receiver = new ReceiverLink({ transport: phone, identity: TEST_IDENTITY, address: 1, nonce: new Uint8Array([1, 2, 3, 4]), clock, random });
    const program = new ReceiverProgram();
    let complete: { missing: number[] | null; rounds: number } | null = null;
    const texts: string[] = [];
    receiver.events.on("statement", (e) => {
      texts.push(e.text);
      program.statement(e.msgId, e.seq, e.text, e.patch);
    });
    receiver.events.on("complete", (e) => {
      program.complete(e.msgId);
      complete = { missing: e.missing, rounds: e.rounds };
    });
    let acked = false;
    sender.events.on("acked", () => (acked = true));

    const startP = Promise.all([receiver.start(), sender.start()]);
    await clock.advance(10);
    await startP;
    const statements = statementsOf(corpus("spec-clinics-patch"));
    sender.send(statements, { patch: false });
    await clock.runUntil(clock.now() + 180_000, () => acked);
    await clock.advance(2000);

    expect(complete).toEqual({ missing: [], rounds: 0 });
    expect(acked).toBe(true);
    expect(texts).toHaveLength(statements.length);
    expect(program.base).toBe(applyMessage("", texts, false));
    expect(laptop.stats.framesHeard).toBeGreaterThanOrEqual(laptop.stats.framesSent); // own echo + the ACK
    expect(phone.stats.framesSent).toBe(2); // HELLO_ACK (once the message is in) and ACK
    sender.stop();
    receiver.stop();
  }, 120_000);

  it("loses the statement played while the phone's microphone is covered, and gets it back through NACK", async () => {
    const clock = new VirtualClock();
    const { air, laptop, phone } = pair(clock);
    const random = seeded(11);
    const sender = new SenderLink({ transport: laptop, hello: { ...TEST_IDENTITY, protocolId: protocolId(laptop.config.protocol) }, clock, random });
    const receiver = new ReceiverLink({ transport: phone, identity: TEST_IDENTITY, address: 1, nonce: new Uint8Array([1, 2, 3, 4]), clock, random });
    const program = new ReceiverProgram();
    const heard: { type: string; seq: number; at: number }[] = [];
    const texts: string[] = [];
    const bySeq = new Map<number, string>();
    let nackAt: number | null = null;
    let complete: { missing: number[] | null; rounds: number } | null = null;
    receiver.events.on("frame", (e) => {
      if (e.direction === "in" && e.frame.dir === SENDER_DIR) heard.push({ type: e.frame.type === FrameType.STMT ? "stmt" : "other", seq: e.frame.seq, at: clock.now() });
    });
    receiver.events.on("statement", (e) => {
      texts.push(e.text);
      bySeq.set(e.seq, e.text);
      program.statement(e.msgId, e.seq, e.text, e.patch);
    });
    receiver.events.on("nack", () => (nackAt ??= clock.now()));
    receiver.events.on("complete", (e) => {
      program.complete(e.msgId);
      complete = { missing: e.missing, rounds: e.rounds };
    });
    let acked = false;
    sender.events.on("acked", () => (acked = true));

    // Cover the phone's microphone for the laptop's third transmission: HELLO, then the first
    // statement, then this one.
    let laptopTx = 0;
    let covered: { startMs: number; endMs: number } | null = null;
    air.onTransmission = (tx) => {
      if (tx.from !== "laptop" || ++laptopTx !== 3) return;
      covered = tx;
      // On a perfect wire the signal is far above the faint noise, so even a finger's 40 dB
      // leaves it decodable; cover it completely here. The room simulation uses 40 dB.
      air.cover("phone", tx.startMs, tx.endMs, 0);
    };

    const startP = Promise.all([receiver.start(), sender.start()]);
    await clock.advance(10);
    await startP;
    const statements = statementsOf(corpus("spec-clinics-patch"));
    sender.send(statements, { patch: false });
    await clock.runUntil(clock.now() + 240_000, () => acked);
    await clock.advance(2000);

    expect(covered).not.toBeNull();
    const c = covered as unknown as { startMs: number; endMs: number };
    // Nothing was decoded from under the cover.
    expect(heard.filter((h) => h.at > c.startMs && h.at <= c.endMs + 300)).toEqual([]);
    // The phone asked once, the laptop resent, and the screen is exactly what was sent.
    expect(nackAt).not.toBeNull();
    expect(complete).toEqual({ missing: [], rounds: 1 });
    expect(acked).toBe(true);
    expect(texts).toHaveLength(statements.length);
    expect([...texts].sort()).toEqual(statements.map((s) => s.text).sort());
    // Statements go out in priority order; the screen is built in seq order (SPEC §12).
    expect(program.base).toBe(applyMessage("", [...bySeq.entries()].sort(([a], [b]) => a - b).map(([, t]) => t), false));
    sender.stop();
    receiver.stop();
  }, 180_000);
});


describe("AudioTransport start and stop (audit A6)", () => {
  /** A microphone that opens only when the test says so, counting opens and closes. */
  function slowMic() {
    let open: () => void = () => {};
    const io = {
      sampleRate: 48_000,
      starts: 0,
      stops: 0,
      start: () => {
        io.starts++;
        return new Promise<void>((r) => (open = r));
      },
      play: () => Promise.resolve(),
      stop: () => {
        io.stops++;
      },
    };
    return { io, open: () => open() };
  }

  it("a stop while the microphone is opening wins: the start fails and releases the mic", async () => {
    const mic = slowMic();
    const t = new AudioTransport({ io: mic.io, config: DEFAULT_AUDIO_CONFIG, clock: new VirtualClock(), ggwave: gg });
    const started = t.start();
    await new Promise((r) => setTimeout(r, 0));
    t.stop();
    mic.open();
    await expect(started).rejects.toThrow(/stopped while starting/);
    expect(mic.io.stops).toBe(2); // stop(), then the late stream
    await expect(t.send(new Uint8Array([1]))).rejects.toThrow(/not started/);
    // And it can start again from scratch.
    const again = t.start();
    await new Promise((r) => setTimeout(r, 0));
    mic.open();
    await again;
    expect(mic.io.starts).toBe(2);
    t.stop();
  });
});
