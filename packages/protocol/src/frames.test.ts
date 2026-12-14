import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { crc8 } from "./crc8";
import { ErrorCode, ProtocolError } from "./errors";
import {
  ALL_PHONES,
  type Codec,
  type Dir,
  FRAME_LIMIT,
  FRAME_OVERHEAD,
  type Frame,
  FrameType,
  MAX_FRAGMENTS,
  TYPE_DIRS,
  decodeFrame,
  encodeFrame,
  frame,
  frameTypeName,
  parseFrame,
} from "./frames";
import { FragmentBuffer, fragment, fragmentFrames, maxFragmentedBytes } from "./fragment";

const ascii = (s: string) => new TextEncoder().encode(s);

describe("crc8", () => {
  it("matches the CRC-8/SMBUS check value", () => {
    expect(crc8(ascii("123456789"))).toBe(0xf4);
    expect(crc8(new Uint8Array(0))).toBe(0);
    expect(crc8(new Uint8Array([0x00]))).toBe(0x00);
    expect(crc8(new Uint8Array([0xff]))).toBe(0xf3);
  });

  it("detects every single flipped bit", () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: FRAME_LIMIT - 1 }), fc.nat(), (data, pick) => {
        const before = crc8(data);
        const bit = pick % (data.length * 8);
        const flipped = data.slice();
        flipped[bit >> 3]! ^= 1 << (bit & 7);
        return crc8(flipped) !== before;
      }),
      { numRuns: 2000 },
    );
  });
});

const TYPES = Object.values(FrameType);

const arbFrame = (frameMax: number) =>
  fc
    .record({
      type: fc.constantFrom(...TYPES),
      dirPick: fc.nat(),
      session: fc.integer({ min: 0, max: 255 }),
      msgId: fc.integer({ min: 0, max: 255 }),
      seq: fc.integer({ min: 0, max: 255 }),
      frag: fc.integer({ min: 0, max: MAX_FRAGMENTS - 1 }),
      last: fc.boolean(),
      codec: fc.constantFrom<Codec>(0, 1, 2),
      patch: fc.boolean(),
      peerPick: fc.integer({ min: 0, max: 253 }),
      payload: fc.uint8Array({ maxLength: frameMax - FRAME_OVERHEAD }),
    })
    .map(({ dirPick, peerPick, ...f }): Frame => {
      const dirs = TYPE_DIRS[f.type];
      const dir = dirs[dirPick % dirs.length]!;
      return { ver: 2, dir, peer: dir === 0 ? peerPick : peerPick + 1, ...f };
    });

describe("frames", () => {
  it("round-trips every type, direction and flag combination", () => {
    for (const type of TYPES) {
      for (const dir of TYPE_DIRS[type]) {
        for (const codec of [0, 1, 2] as const) {
          for (const patch of [false, true]) {
            for (const last of [false, true]) {
              const f: Frame = { ver: 2, dir, type, session: 0xa7, msgId: 254, seq: 9, frag: 15, last, codec, patch, peer: dir === 0 ? 0 : 254, payload: ascii("x=1") };
              const bytes = encodeFrame(f);
              expect(bytes.length).toBe(FRAME_OVERHEAD + 3);
              expect(decodeFrame(bytes)).toEqual(f);
            }
          }
        }
      }
    }
  });

  it("round-trips random frames at every frameMax the spike considered", () => {
    for (const frameMax of [60, 120, FRAME_LIMIT]) {
      fc.assert(
        fc.property(arbFrame(frameMax), (f) => {
          expect(decodeFrame(encodeFrame(f, frameMax), frameMax)).toEqual(f);
        }),
        { numRuns: 500 },
      );
    }
  });

  it("lays out the header bits as SPEC §9 and A18 specify", () => {
    const bytes = encodeFrame(
      frame({ dir: 1, type: FrameType.RPC_CALL, session: 0x12, msgId: 0x34, seq: 0x56, frag: 3, last: true, codec: 1, patch: true, peer: 0x2a, payload: new Uint8Array([0xaa]) }),
    );
    expect([...bytes.subarray(0, 7)]).toEqual([0b10_1_10001, 0x12, 0x34, 0x56, 0b1_01_1_0011, 0x2a, 0xaa]);
    expect(bytes[7]).toBe(crc8(bytes, 0, 7));
  });

  it("defaults peer to every phone going down and to address 1 coming up", () => {
    expect(frame({ dir: 0, type: FrameType.END, session: 1, msgId: 1 }).peer).toBe(ALL_PHONES);
    expect(frame({ dir: 1, type: FrameType.ACK, session: 1, msgId: 1 }).peer).toBe(1);
  });

  it("refuses a phone frame from address 0 or 255, and a laptop frame to 255", () => {
    const up = frame({ dir: 1, type: FrameType.ACK, session: 1, msgId: 1 });
    expect(() => encodeFrame({ ...up, peer: 0 })).toThrow(/address must be 1-254/);
    expect(() => encodeFrame({ ...up, peer: 255 })).toThrow(/address must be 1-254/);
    expect(() => encodeFrame(frame({ dir: 0, type: FrameType.END, session: 1, msgId: 1, peer: 255 }))).toThrow(/peer must be 0-254/);
    const resign = (b: Uint8Array) => {
      b[b.length - 1] = crc8(b, 0, b.length - 1);
      return b;
    };
    const zero = encodeFrame(up);
    zero[5] = 0;
    expect(parseFrame(resign(zero))).toEqual({ ok: false, reason: "peer" });
    const down = encodeFrame(frame({ dir: 0, type: FrameType.END, session: 1, msgId: 1 }));
    down[5] = 255;
    expect(parseFrame(resign(down))).toEqual({ ok: false, reason: "peer" });
  });

  it("accepts a frame of exactly frameMax and refuses one byte more", () => {
    const fits = frame({ dir: 0, type: FrameType.STMT, session: 1, msgId: 1, payload: new Uint8Array(120 - FRAME_OVERHEAD) });
    expect(encodeFrame(fits, 120)).toHaveLength(120);
    const over = { ...fits, payload: new Uint8Array(120 - FRAME_OVERHEAD + 1) };
    expect(() => encodeFrame(over, 120)).toThrow(/over frameMax 120/);
    expect(parseFrame(encodeFrame(over, FRAME_LIMIT), 120)).toEqual({ ok: false, reason: "long" });
  });

  it("rejects bad CRC, wrong version, short frames, codec 11, unknown types and wrong directions", () => {
    const good = encodeFrame(frame({ dir: 0, type: FrameType.STMT, session: 5, msgId: 6, payload: ascii("abc") }));
    const resign = (b: Uint8Array) => {
      b[b.length - 1] = crc8(b, 0, b.length - 1);
      return b;
    };

    const badCrc = good.slice();
    badCrc[badCrc.length - 1]! ^= 0x01;
    expect(parseFrame(badCrc)).toEqual({ ok: false, reason: "crc" });

    for (const ver of [0b00, 0b01, 0b11]) {
      const b = good.slice();
      b[0] = (ver << 6) | (b[0]! & 0x3f);
      expect(parseFrame(resign(b))).toEqual({ ok: false, reason: "version" });
    }

    for (let n = 0; n < FRAME_OVERHEAD; n++) expect(parseFrame(good.slice(0, n))).toEqual({ ok: false, reason: "short" });

    const codec3 = good.slice();
    codec3[4]! |= 0b0110_0000;
    expect(parseFrame(resign(codec3))).toEqual({ ok: false, reason: "codec" });

    const pack = good.slice();
    pack[0] = (pack[0]! & 0xe0) | 0x07; // reserved PACK
    expect(parseFrame(resign(pack))).toEqual({ ok: false, reason: "type" });

    const echo = good.slice();
    echo[0]! |= 0x20; // a STMT claiming to come from the receiver
    expect(parseFrame(resign(echo))).toEqual({ ok: false, reason: "direction" });

    expect(decodeFrame(badCrc)).toBeNull();
  });

  it("detects any single-bit error anywhere in a frame", () => {
    fc.assert(
      fc.property(arbFrame(FRAME_LIMIT), fc.nat(), (f, pick) => {
        const bytes = encodeFrame(f);
        const bit = pick % (bytes.length * 8);
        bytes[bit >> 3]! ^= 1 << (bit & 7);
        return decodeFrame(bytes) === null;
      }),
      { numRuns: 2000 },
    );
  });

  it("refuses to encode fields the header cannot carry", () => {
    const base = frame({ dir: 0, type: FrameType.STMT, session: 1, msgId: 1 });
    const bad: Array<[Partial<Frame> & Record<string, unknown>, RegExp]> = [
      [{ session: 256 }, /session/],
      [{ msgId: -1 }, /msgId/],
      [{ seq: 1.5 }, /seq/],
      [{ frag: 16 }, /frag/],
      [{ codec: 3 as Codec }, /codec/],
      [{ dir: 1 as Dir }, /cannot travel with dir 1/],
      [{ type: 0x07 as FrameType }, /unknown frame type 0x07/],
      [{ ver: 1 as 2 }, /version/],
    ];
    for (const [patch, msg] of bad) expect(() => encodeFrame({ ...base, ...patch } as Frame)).toThrow(msg);
    expect(() => encodeFrame(base, 6)).toThrow(/frameMax/);
    expect(() => encodeFrame(base, 141)).toThrow(/frameMax/);
  });

  it("copies the payload out of the received buffer", () => {
    const bytes = encodeFrame(frame({ dir: 0, type: FrameType.STMT, session: 1, msgId: 1, payload: ascii("hi") }));
    const f = decodeFrame(bytes)!;
    bytes.fill(0);
    expect(new TextDecoder().decode(f.payload)).toBe("hi");
  });

  it("names types for logs", () => {
    expect(frameTypeName(FrameType.HELLO_ACK)).toBe("HELLO_ACK");
    expect(frameTypeName(0x07)).toBe("0x07");
  });
});

describe("fragmentation", () => {
  const frameMax = 120;
  const size = frameMax - FRAME_OVERHEAD;
  const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 0xff);

  it("keeps a payload of exactly frameMax - 6 in one frame and splits one byte more into two", () => {
    expect(fragment(bytes(size), frameMax)).toHaveLength(1);
    const two = fragment(bytes(size + 1), frameMax);
    expect(two.map((c) => c.length)).toEqual([size, 1]);
  });

  it("allows 16 fragments and refuses 17 with error 0x04", () => {
    expect(fragment(bytes(size * 16), frameMax)).toHaveLength(16);
    expect(maxFragmentedBytes(frameMax)).toBe(size * 16);
    let err: unknown;
    try {
      fragment(bytes(size * 16 + 1), frameMax);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ProtocolError);
    expect((err as ProtocolError).code).toBe(ErrorCode.STATEMENT_TOO_LARGE);
  });

  it("sends an empty payload as one empty frame", () => {
    expect(fragment(new Uint8Array(0), frameMax)).toEqual([new Uint8Array(0)]);
  });

  it("builds frames with frag indexes and last on the final one, all within frameMax", () => {
    const frames = fragmentFrames({ dir: 0, type: FrameType.STMT, session: 9, msgId: 3, seq: 4, codec: 1, patch: true }, bytes(size * 2 + 5), frameMax);
    expect(frames.map((f) => [f.frag, f.last])).toEqual([[0, false], [1, false], [2, true]]);
    for (const f of frames) expect(encodeFrame(f, frameMax).length).toBeLessThanOrEqual(frameMax);
  });

  it("reassembles fragments in any order, with duplicates, exactly once", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: size * 16 }), fc.integer(), (n, seed) => {
        const payload = bytes(n);
        const frames = fragmentFrames({ dir: 0, type: FrameType.STMT, session: 1, msgId: 1, seq: 0, codec: 1, patch: false }, payload, frameMax);
        const order = fc.sample(fc.shuffledSubarray([...frames, ...frames], { minLength: frames.length * 2 }), { seed, numRuns: 1 })[0]!;
        const buf = new FragmentBuffer();
        const results = order.map((f) => buf.add(f)).filter((r) => r !== null);
        expect(results).toHaveLength(1);
        expect(results[0]!.bytes).toEqual(payload);
        expect(results[0]!.codec).toBe(1);
        expect(buf.complete).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("starts over when a fragment arrives in the other encoding (A16)", () => {
    const head = { dir: 0, type: FrameType.STMT, session: 1, msgId: 1, seq: 0, patch: false } as const;
    const zipped = fragmentFrames({ ...head, codec: 1 }, bytes(size + 3), frameMax);
    const raw = fragmentFrames({ ...head, codec: 0 }, bytes(size * 2 + 9), frameMax);
    const buf = new FragmentBuffer();
    expect(buf.add(zipped[0]!)).toBeNull(); // the codec A copy's first half, then it is lost
    expect(buf.add(raw[1]!)).toBeNull(); // the raw retransmission: the half above is useless now
    expect(buf.add(zipped[1]!)).toBeNull(); // a late codec A half cannot join the raw parts either
    expect(buf.add(raw[0]!)).toBeNull();
    expect(buf.add(raw[1]!)).toBeNull();
    const r = buf.add(raw[2]!);
    expect(r?.codec).toBe(0);
    expect(r?.bytes).toEqual(bytes(size * 2 + 9));
  });

  it("waits while any fragment up to last is missing", () => {
    const frames = fragmentFrames({ dir: 0, type: FrameType.STMT, session: 1, msgId: 1, seq: 0, codec: 0, patch: false }, bytes(size * 3), frameMax);
    const buf = new FragmentBuffer();
    expect(buf.add(frames[2]!)).toBeNull();
    expect(buf.add(frames[0]!)).toBeNull();
    expect(buf.received).toBe(2);
    expect(buf.add(frames[1]!)?.bytes).toEqual(bytes(size * 3));
  });

  it("restarts collection when a fragment contradicts the known last", () => {
    const buf = new FragmentBuffer();
    const f = (frag: number, last: boolean, fill: number) => ({ frag, last, codec: 0 as Codec, patch: false, payload: new Uint8Array([fill]) });
    expect(buf.add(f(0, false, 1))).toBeNull();
    expect(buf.add(f(2, true, 1))).toBeNull();
    // A corrupted frame claiming last at 1 contradicts last at 2: start over from it.
    expect(buf.add(f(1, true, 9))).toBeNull();
    expect(buf.add(f(0, false, 8))?.bytes).toEqual(new Uint8Array([8, 9]));
  });
});
