// SPEC §16 integration test 4, audio without air: every Cicada frame type, encoded with the
// protocol package, through ggwave encode and straight into decode, in the deployment's
// protocol and DSS mode. Proves bindings, sizes and binary safety without speakers.

import {
  Codec, DICT_ID, DICT_SHA256, ErrorCode, FrameType, RECEIVER_DIR, SENDER_DIR, decodeFrame, encodeA, encodeEnd, encodeError, encodeFrame,
  encodeHello, encodeHelloAck, encodeJson, encodeNack, frame, hash4FromHex, maxPayload,
} from "@cicada/protocol";
import type { GgwaveModule } from "ggwave";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_AUDIO_CONFIG } from "./config";
import { type Modem, createModem, decodeWaveform, loadGgwave } from "./modem";
import { PROTOCOLS, protocolId } from "./protocols";

let gg: GgwaveModule;
const modems: Modem[] = [];
beforeAll(async () => {
  gg = await loadGgwave();
});
afterEach(() => modems.splice(0).forEach((m) => m.dispose()));

const { protocol, dss, volume, frameMax } = DEFAULT_AUDIO_CONFIG;
const ids = { libHash: hash4FromHex("9a85cac8"), dictId: DICT_ID, dictHash: hash4FromHex(DICT_SHA256) };
const session = 0xa7;
// The return-path JSON payloads always go out deflated in these tests, so codec A is exercised.
const encodeJsonA = (v: unknown) => {
  const e = encodeJson(v);
  if (e.codec !== Codec.A) throw new Error("expected codec A to win for this payload");
  return e.bytes;
};

function framesOfEveryType(): [string, Uint8Array][] {
  const stmt = encodeA('hdr=CardHeader("Register household","Flood relief, Ward 4")');
  const all = Uint8Array.from({ length: maxPayload(frameMax) }, (_, i) => (i * 37 + 11) & 0xff);
  const f = (name: string, fields: Parameters<typeof frame>[0]) => [name, encodeFrame(frame(fields), frameMax)] as [string, Uint8Array];
  return [
    f("HELLO", { dir: SENDER_DIR, type: FrameType.HELLO, session, msgId: 0, payload: encodeHello({ ...ids, protocolId: protocolId(protocol), frameMax, phones: 1 }) }),
    f("HELLO_ACK", { dir: RECEIVER_DIR, type: FrameType.HELLO_ACK, session, msgId: 0, payload: encodeHelloAck({ ok: true, ...ids, protocolId: protocolId(protocol), frameMax, phones: 1, nonce: new Uint8Array([1, 2, 3, 4]) }) }),
    f("STMT (codec A)", { dir: SENDER_DIR, type: FrameType.STMT, session, msgId: 1, seq: 1, codec: stmt.codec, payload: stmt.bytes }),
    f("STMT (all byte values, full frame)", { dir: SENDER_DIR, type: FrameType.STMT, session, msgId: 1, seq: 2, codec: Codec.RAW, payload: all }),
    f("END", { dir: SENDER_DIR, type: FrameType.END, session, msgId: 1, payload: encodeEnd({ count: 14, mode: 0, programHash: hash4FromHex("01020304"), phones: 1 }) }),
    f("ACK", { dir: RECEIVER_DIR, type: FrameType.ACK, session, msgId: 1 }),
    f("NACK", { dir: RECEIVER_DIR, type: FrameType.NACK, session, msgId: 1, payload: encodeNack([2, 9, 13], 14) }),
    f("ACTION", { dir: RECEIVER_DIR, type: FrameType.ACTION, session, msgId: 3, codec: Codec.A, payload: encodeJsonA({ t: "c", m: "Registered household", c: { need: "water" } }) }),
    f("RPC_CALL", { dir: RECEIVER_DIR, type: FrameType.RPC_CALL, session, msgId: 4, seq: 7, codec: Codec.A, payload: encodeJsonA({ n: "list_clinics", a: { need: "food" } }) }),
    f("RPC_RESULT", { dir: SENDER_DIR, type: FrameType.RPC_RESULT, session, msgId: 4, seq: 7, codec: Codec.A, payload: encodeJsonA({ ok: true, d: { rows: [{ name: "Market Road Aid Point", km: 0.9 }] } }) }),
    f("ERROR", { dir: RECEIVER_DIR, type: FrameType.ERROR, session, msgId: 1, payload: encodeError({ code: ErrorCode.PROGRAM_HASH_MISMATCH, text: "program hash mismatch" }, maxPayload(frameMax)) }),
  ];
}

describe("integration test 4: every frame type through ggwave, no air", () => {
  it(`decodes byte for byte on ${protocol}, DSS ${dss ? "on" : "off"}, at 48 and 44.1 kHz`, () => {
    for (const rate of [48_000, 44_100]) {
      const m = createModem(gg, { sampleRate: rate, dss, rxProtocols: [protocol] });
      modems.push(m);
      for (const [name, bytes] of framesOfEveryType()) {
        const got = decodeWaveform(m, m.encode(bytes, protocol, volume));
        expect(got, `${name} at ${rate} Hz`).toHaveLength(1);
        expect([...got[0]!], `${name} at ${rate} Hz`).toEqual([...bytes]);
        expect(decodeFrame(got[0]!, frameMax), name).not.toBeNull();
      }
      m.dispose();
      modems.pop();
    }
  });

  it("the largest frame fits ggwave's limit, and a receiver hears only its own protocol", () => {
    const tx = createModem(gg, { sampleRate: 48_000, dss, rxProtocols: [protocol] });
    const other = PROTOCOLS.find((p) => p !== protocol && p.startsWith(protocol.split("_")[0]!))!;
    modems.push(tx);
    const [, big] = framesOfEveryType()[3]!;
    expect(big.length).toBe(frameMax);
    expect(decodeWaveform(tx, tx.encode(big, other, volume))).toHaveLength(0);
  });
});
