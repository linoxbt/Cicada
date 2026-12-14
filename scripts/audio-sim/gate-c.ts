// One Gate C trial (SPEC §17, Dec 15): the production link engines and AudioTransport, on a
// laptop and a phone in the simulated room, deliver the full first screen. Both directions
// travel as sound: HELLO, statements and END to the phone; HELLO_ACK, NACK and ACK back.
//
// Gate C: the full first screen over air at 1 m with 90%+ first-pass frames. A statement
// frame passes first time when the phone decodes it before the laptop sends it again.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ReceiverLink, ReceiverProgram, SenderLink, applyMessage } from "@cicada/link";
import { TEST_IDENTITY, seeded, statementsOf } from "@cicada/link/harness";
import { decodeFrame, frameTypeName } from "@cicada/protocol";
import { type Transport, VirtualClock } from "@cicada/transport";
import { SharedAir } from "@cicada/transport-audio/air";
import { AudioTransport, DEFAULT_SELF_TAIL_MS } from "@cicada/transport-audio";
import { type AudioConfig, DEFAULT_AUDIO_CONFIG } from "@cicada/transport-audio/config";
import { createModem } from "@cicada/transport-audio/modem";
import { protocolId } from "@cicada/transport-audio/protocols";
import type { GgwaveModule } from "ggwave";
import type { Scenario } from "./channel";
import { rms } from "./dsp";
import { roomAir } from "./room-air";

const root = resolve(import.meta.dirname, "../..");
export const FIRST_SCREEN = statementsOf(readFileSync(resolve(root, "corpus/programs/spec-first-screen.oui"), "utf8"));

export interface TrialResult {
  scenarioId: string;
  seed: number;
  /** Statement frames of the first pass, and how many of them the phone decoded first time. */
  stmtFrames: number;
  stmtFirstPass: number;
  /** HELLO and END decoded first time. */
  helloFirstPass: boolean;
  endFirstPass: boolean;
  /** The phone completed the message with nothing missing, and its program is exactly what was sent. */
  complete: boolean;
  exact: boolean;
  nackRounds: number;
  /** Seconds from the send to the phone completing the message, and to the laptop hearing the ACK. */
  completeS: number | null;
  ackS: number | null;
  /** Transmissions by each side. */
  laptopTx: number;
  phoneTx: number;
  /** Seconds the phone's busy flag was up while the laptop was silent (false busy from noise). */
  phoneFalseBusyS: number;
  /** Seconds of simulated air. */
  simulatedS: number;
  protocol: string;
}

/** Counts each frame the laptop sends, by identity. */
class CountingSender implements Transport {
  readonly sends = new Map<string, number>();
  constructor(readonly inner: AudioTransport) {}
  get name() {
    return this.inner.name;
  }
  get mtu() {
    return this.inner.mtu;
  }
  start() {
    return this.inner.start();
  }
  send(b: Uint8Array) {
    const f = decodeFrame(b, this.inner.mtu);
    if (f) {
      const k = keyOf(f);
      this.sends.set(k, (this.sends.get(k) ?? 0) + 1);
    }
    return this.inner.send(b);
  }
  onFrame(cb: (b: Uint8Array) => void) {
    return this.inner.onFrame(cb);
  }
  onBusyChange(cb: (busy: boolean) => void) {
    return this.inner.onBusyChange(cb);
  }
  stop() {
    this.inner.stop();
  }
}

/** How long after a remote sound ends the busy flag may stay up (hangover plus smoothing). */
const BUSY_TAIL_MS = 400;

const keyOf = (f: { type: number; msgId: number; seq: number; frag: number }) => `${frameTypeName(f.type)}:${f.msgId}:${f.seq}:${f.frag}`;

/** Digital RMS of a sounding transmission at the configured volume (what maps to dB SPL at 1 m). */
export function signalRmsOf(gg: GgwaveModule, config: AudioConfig): number {
  const m = createModem(gg, { sampleRate: 48_000, dss: config.dss, rxProtocols: [config.protocol] });
  try {
    return rms(m.encode(new Uint8Array(60).map((_, i) => (i * 73 + 5) & 0xff), config.protocol, config.volume));
  } finally {
    m.dispose();
  }
}

/** A finger over a phone's microphone: about 40 dB less of everything. */
export const FINGER_GAIN = 0.01;

export interface TrialOptions {
  scenario: Scenario;
  /** The row this trial reports under; the scenario's id when omitted. */
  label?: string;
  seed: number;
  config?: AudioConfig;
  /** Simulated seconds before giving up. */
  limitS?: number;
  /**
   * Cover the phone's microphone (a finger, 40 dB) for the laptop's Nth transmission, counting
   * HELLO as 1 (PHASES Phase 5 exit: NACK recovery after covering the mic).
   */
  coverTx?: number;
}

export async function runTrial(gg: GgwaveModule, opts: TrialOptions): Promise<TrialResult> {
  const { scenario, seed } = opts;
  const config = opts.config ?? DEFAULT_AUDIO_CONFIG;
  const clock = new VirtualClock();
  const air = new SharedAir({ clock, ...roomAir({ scenario, signalRms: signalRmsOf(gg, config), seed }) });
  if (opts.coverTx) {
    let n = 0;
    air.onTransmission = (tx) => {
      if (tx.from === "laptop" && ++n === opts.coverTx) air.cover("phone", tx.startMs, tx.endMs, FINGER_GAIN);
    };
  }
  const laptopAudio = new AudioTransport({ io: air.device("laptop", 48_000), config, clock, ggwave: gg });
  const phoneAudio = new AudioTransport({ io: air.device("phone", scenario.captureRate), config, clock, ggwave: gg });
  const laptop = new CountingSender(laptopAudio);
  const random = seeded(seed);
  const sender = new SenderLink({ transport: laptop, hello: { ...TEST_IDENTITY, protocolId: protocolId(config.protocol) }, clock, random });
  const receiver = new ReceiverLink({ transport: phoneAudio, identity: TEST_IDENTITY, address: 1, nonce: new Uint8Array([1, 2, 3, 4]), clock, random });

  // First pass: decoded by the phone before the laptop sent that frame a second time.
  const firstPass = new Set<string>();
  phoneAudio.onFrame((b) => {
    const f = decodeFrame(b, config.frameMax);
    if (f && f.dir === 0 && laptop.sends.get(keyOf(f)) === 1) firstPass.add(keyOf(f));
  });
  // False busy: the phone's busy flag up while the air carried nothing from the laptop.
  let busySince: number | null = null;
  let falseBusyMs = 0;
  phoneAudio.onBusyChange((busy) => {
    if (busy) busySince = clock.now();
    else if (busySince !== null) {
      const [a, b] = [busySince, clock.now()];
      busySince = null;
      // Subtract the time anything was sounding: the laptop's frames (plus the busy hangover
      // after them) and the phone's own replies (plus its echo tail).
      let overlap = 0;
      for (const t of air.transmissions) {
        const tail = t.from === "laptop" ? BUSY_TAIL_MS : DEFAULT_SELF_TAIL_MS;
        overlap += Math.max(0, Math.min(b, t.endMs + tail) - Math.max(a, t.startMs));
      }
      falseBusyMs += Math.max(0, b - a - overlap);
    }
  });

  const program = new ReceiverProgram();
  const texts: { seq: number; text: string }[] = [];
  let done: { missing: number[] | null; rounds: number; at: number } | null = null;
  let ackAt: number | null = null;
  receiver.events.on("statement", (e) => {
    texts.push({ seq: e.seq, text: e.text });
    program.statement(e.msgId, e.seq, e.text, e.patch);
  });
  receiver.events.on("complete", (e) => {
    program.complete(e.msgId);
    done = { missing: e.missing, rounds: e.rounds, at: clock.now() };
  });
  sender.events.on("acked", () => (ackAt ??= clock.now()));

  try {
    const started = Promise.all([receiver.start(), sender.start()]);
    await clock.advance(10);
    await started;
    await clock.advance(2000); // both microphones learn the room's noise floor
    const t0 = clock.now();
    sender.send(FIRST_SCREEN, { patch: false });
    await clock.runUntil(t0 + (opts.limitS ?? 400) * 1000, () => ackAt !== null);
    await clock.advance(3000);

    const d = done as { missing: number[] | null; rounds: number; at: number } | null;
    const firstSent = [...laptop.sends.keys()];
    const stmt = firstSent.filter((k) => k.startsWith("STMT:"));
    return {
      scenarioId: opts.label ?? scenario.id,
      seed,
      stmtFrames: stmt.length,
      stmtFirstPass: stmt.filter((k) => firstPass.has(k)).length,
      helloFirstPass: firstSent.some((k) => k.startsWith("HELLO:") && firstPass.has(k)),
      endFirstPass: firstSent.some((k) => k.startsWith("END:") && firstPass.has(k)),
      complete: d !== null && d.missing !== null && d.missing.length === 0,
      // Every statement arrived exactly once, byte for byte, and the phone's program is their
      // merge in sequence order (the receiver orders by seq, whatever order they arrived in).
      exact:
        JSON.stringify(texts.map((t) => t.text).sort()) === JSON.stringify(FIRST_SCREEN.map((s) => s.text).sort()) &&
        program.base === applyMessage("", [...texts].sort((a, b) => a.seq - b.seq).map((t) => t.text), false),
      nackRounds: d?.rounds ?? 0,
      completeS: d ? (d.at - t0) / 1000 : null,
      ackS: ackAt !== null ? (ackAt - t0) / 1000 : null,
      laptopTx: air.transmissions.filter((t) => t.from === "laptop").length,
      phoneTx: air.transmissions.filter((t) => t.from === "phone").length,
      phoneFalseBusyS: falseBusyMs / 1000,
      simulatedS: clock.now() / 1000,
      protocol: config.protocol,
    };
  } finally {
    sender.stop();
    receiver.stop();
  }
}
