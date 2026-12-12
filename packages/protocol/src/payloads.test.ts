import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ErrorCode } from "./errors";
import {
  END_BYTES,
  HELLO_ACK_BYTES,
  HELLO_BYTES,
  type Hello,
  decodeEnd,
  decodeError,
  decodeHello,
  decodeHelloAck,
  decodeNack,
  encodeEnd,
  encodeError,
  encodeHello,
  encodeHelloAck,
  encodeNack,
  hash4Equal,
  hash4FromHex,
  hash4Hex,
  helloMismatch,
} from "./payloads";

const hello: Hello = {
  libHash: hash4FromHex("a1b2c3d4e5"),
  dictId: 1,
  dictHash: hash4FromHex("0badf00d"),
  protocolId: 1,
  frameMax: 120,
};

describe("HELLO and HELLO_ACK", () => {
  it("round-trip with the SPEC §9 byte layout", () => {
    const p = encodeHello(hello);
    expect(p).toHaveLength(HELLO_BYTES);
    expect([...p]).toEqual([0xa1, 0xb2, 0xc3, 0xd4, 1, 0x0b, 0xad, 0xf0, 0x0d, 1, 120]);
    expect(decodeHello(p)).toEqual(hello);
    for (const ok of [true, false]) {
      const a = encodeHelloAck({ ...hello, ok });
      expect(a).toHaveLength(HELLO_ACK_BYTES);
      expect(decodeHelloAck(a)).toEqual({ ...hello, ok });
    }
  });

  it("reject payloads of the wrong length", () => {
    expect(decodeHello(new Uint8Array(10))).toBeNull();
    expect(decodeHello(new Uint8Array(12))).toBeNull();
    expect(decodeHelloAck(new Uint8Array(11))).toBeNull();
  });

  it("name the first mismatch: library, then dictionary", () => {
    const ours = { libHash: hello.libHash, dictId: 1, dictHash: hello.dictHash };
    expect(helloMismatch(hello, ours)).toBeNull();
    expect(helloMismatch({ ...hello, frameMax: 60, protocolId: 2 }, ours)).toBeNull();
    expect(helloMismatch({ ...hello, libHash: hash4FromHex("00000000") }, ours)).toBe(ErrorCode.LIBRARY_MISMATCH);
    expect(helloMismatch({ ...hello, dictId: 2 }, ours)).toBe(ErrorCode.DICTIONARY_MISMATCH);
    expect(helloMismatch({ ...hello, dictHash: hash4FromHex("00000000") }, ours)).toBe(ErrorCode.DICTIONARY_MISMATCH);
  });

  it("convert hash prefixes to and from hex", () => {
    expect(hash4Hex(hash4FromHex("DEADbeef99"))).toBe("deadbeef");
    expect(hash4Equal(hash4FromHex("01020304"), new Uint8Array([1, 2, 3, 4]))).toBe(true);
    expect(() => hash4FromHex("xyz")).toThrow(/hex/);
  });
});

describe("END", () => {
  it("round-trips count, mode and program hash", () => {
    const e = { count: 9, mode: 1 as const, programHash: hash4FromHex("cafebabe") };
    const p = encodeEnd(e);
    expect(p).toHaveLength(END_BYTES);
    expect([...p]).toEqual([9, 1, 0xca, 0xfe, 0xba, 0xbe]);
    expect(decodeEnd(p)).toEqual(e);
  });

  it("refuses bad counts and modes, and rejects malformed payloads", () => {
    expect(() => encodeEnd({ count: 256, mode: 0, programHash: new Uint8Array(4) })).toThrow(/count/);
    expect(() => encodeEnd({ count: 1, mode: 2 as 0, programHash: new Uint8Array(4) })).toThrow(/mode/);
    expect(() => encodeEnd({ count: 1, mode: 0, programHash: new Uint8Array(3) })).toThrow(/programHash/);
    expect(decodeEnd(new Uint8Array([1, 2, 0, 0, 0, 0]))).toBeNull();
    expect(decodeEnd(new Uint8Array(5))).toBeNull();
  });
});

describe("NACK bitmap", () => {
  it("sets bit i for missing statement i, LSB first, in ceil(count / 8) bytes", () => {
    expect([...encodeNack([0, 3, 8], 9)]).toEqual([0b0000_1001, 0b0000_0001]);
    expect(encodeNack([7], 8)).toHaveLength(1);
  });

  it("is empty when nothing is missing, meaning resend END", () => {
    expect(encodeNack([], 9)).toHaveLength(0);
    expect(decodeNack(new Uint8Array(0))).toEqual([]);
  });

  it("round-trips any set of missing statements", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 255 }).chain((count) => fc.tuple(fc.constant(count), fc.uniqueArray(fc.nat(count - 1)))), ([count, missing]) => {
        expect(decodeNack(encodeNack(missing, count))).toEqual([...missing].sort((a, b) => a - b));
      }),
    );
  });

  it("refuses seq values outside the message", () => {
    expect(() => encodeNack([9], 9)).toThrow(/outside/);
  });
});

describe("ERROR", () => {
  it("round-trips a code and text", () => {
    expect(decodeError(encodeError({ code: 0x05, text: "unknown tool foo" }, 114))).toEqual({ code: 0x05, text: "unknown tool foo" });
  });

  it("cuts long text at a character boundary and keeps the code", () => {
    const p = encodeError({ code: 0x03, text: "héllo wörld" }, 3); // code + 2 bytes: "h" then a split "é"
    expect(p).toHaveLength(2);
    expect(decodeError(p)).toEqual({ code: 0x03, text: "h" });
  });

  it("rejects an empty payload", () => {
    expect(decodeError(new Uint8Array(0))).toBeNull();
  });
});
