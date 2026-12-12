// The fake microphone for the phone-over-sound browser test: the real SenderLink sends the
// reference first screen (HELLO with this build's identity, every statement frame, END),
// each frame is encoded by ggwave at the build's audio settings, and the whole message is
// written as a 48 kHz WAV. Chromium plays it into the phone page as its microphone.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { libraryHash } from "@cicada/library/hash";
import spec from "@cicada/library/spec" with { type: "json" };
import { SenderLink } from "@cicada/link";
import { statementsOf } from "@cicada/link/harness";
import { DICT_ID, DICT_SHA256, FrameType, decodeFrame, hash4FromHex } from "@cicada/protocol";
import { Listeners, type Transport, VirtualClock } from "@cicada/transport";
import { audioConfigFrom } from "@cicada/transport-audio/config";
import { createModem, loadGgwave } from "@cicada/transport-audio/modem";
import { protocolId } from "@cicada/transport-audio/protocols";
import { encodeWav16, sequence } from "../../../scripts/audio-spike/wav";

export const SOUND_WAV = fileURLToPath(new URL("./.artifacts/first-screen.wav", import.meta.url));
const RATE = 48_000;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const FIRST_SCREEN_TEXT = readFileSync(resolve(root, "corpus/programs/spec-first-screen.oui"), "utf8");

/** Records what a SenderLink sends; nothing ever answers. */
class Recorder implements Transport {
  readonly name = "recorder";
  readonly frames: Uint8Array[] = [];
  private readonly busy = new Listeners<boolean>();
  constructor(readonly mtu: number) {}
  async start() {}
  async send(b: Uint8Array) {
    this.frames.push(b);
  }
  onFrame() {
    return () => {};
  }
  onBusyChange(cb: (busy: boolean) => void) {
    return this.busy.add(cb);
  }
  stop() {}
}

/** The frames of one first-pass transmission of the reference first screen, HELLO to END. */
export async function firstScreenFrames(config = audioConfigFrom(process.env)): Promise<Uint8Array[]> {
  const lib = await libraryHash(spec.schema);
  const clock = new VirtualClock();
  const rec = new Recorder(config.frameMax);
  const sender = new SenderLink({
    transport: rec,
    hello: { libHash: hash4FromHex(lib.sha256), dictId: DICT_ID, dictHash: hash4FromHex(DICT_SHA256), protocolId: protocolId(config.protocol) },
    clock,
  });
  await sender.start();
  sender.send(statementsOf(FIRST_SCREEN_TEXT), { patch: false });
  const ended = () => rec.frames.some((b) => decodeFrame(b, config.frameMax)?.type === FrameType.END);
  await clock.runUntil(120_000, ended);
  sender.stop();
  const end = rec.frames.findIndex((b) => decodeFrame(b, config.frameMax)?.type === FrameType.END);
  return rec.frames.slice(0, end + 1);
}

export async function writeSoundFixture(path = SOUND_WAV): Promise<{ path: string; frames: number; seconds: number }> {
  const config = audioConfigFrom(process.env);
  const frames = await firstScreenFrames(config);
  const gg = await loadGgwave();
  const modem = createModem(gg, { sampleRate: RATE, dss: config.dss, rxProtocols: [config.protocol] });
  try {
    const clips = frames.map((f) => modem.encode(f, config.protocol, config.volume));
    // 1.5 s of silence first: the page starts its microphone a moment after the tap.
    const audio = sequence(clips, RATE, 150, 1500);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, encodeWav16(audio, RATE));
    return { path, frames: frames.length, seconds: audio.length / RATE };
  } finally {
    modem.dispose();
  }
}
