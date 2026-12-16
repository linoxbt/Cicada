// Fixed-layout payloads of the control frames (SPEC §9): HELLO, HELLO_ACK, END, NACK and
// ERROR. Every decoder returns null for a payload of the wrong shape instead of throwing,
// because a frame that passed its CRC can still come from a buggy or foreign peer.

import { ErrorCode, ProtocolError } from "./errors";

/** The four-byte identity values compared in HELLO: a hash prefix as raw bytes. */
export type Hash4 = Uint8Array;

export interface Hello {
  /** First 4 bytes of the library's SHA-256 (packages/library hash.ts). */
  libHash: Hash4;
  dictId: number;
  /** First 4 bytes of dict-v1.sha256. */
  dictHash: Hash4;
  /** ggwave protocol id the sender transmits with. */
  protocolId: number;
  frameMax: number;
  /**
   * How many phones the laptop expects to answer (A18), at least 1. Phones spread their
   * replies over this many reply slots so they do not all talk at once.
   */
  phones: number;
}

export interface HelloAck extends Hello {
  ok: boolean;
  /**
   * The phone's random 4-byte identity (A18). Two phones that picked the same address have
   * different nonces, so the laptop can tell them apart and ask one to move.
   */
  nonce: Hash4;
}

/** END mode byte: 0 full program, 1 edit-mode patch. */
export type EndMode = 0 | 1;

export interface End {
  /** Statements in this message: seq values 0 to count - 1. */
  count: number;
  mode: EndMode;
  programHash: Hash4;
  /** Phones expected to answer this END (A18), at least 1: the reply spread, as in HELLO. */
  phones: number;
}

export interface ErrorPayload {
  code: number;
  text: string;
}

export const HELLO_BYTES = 12;
export const HELLO_ACK_BYTES = 17;
export const END_BYTES = 7;
/**
 * An END may carry one more byte, this padding, which the receiver ignores (A19). The laptop
 * alternates the two lengths on repeats: a different length moves every tone of the frame, so a
 * room that swallows one END's sound does not swallow every copy (A16 does the same for
 * statements by alternating codecs).
 */
export const END_PAD = 0xa5;
/** count is one byte, so a message holds at most 255 statements (seq 0-254). */
export const MAX_STATEMENTS = 255;

function byte(name: string, v: number): number {
  if (!Number.isInteger(v) || v < 0 || v > 255) throw new ProtocolError(`${name} must be a byte (0-255), got ${v}`);
  return v;
}

function hash4(name: string, h: Uint8Array): Uint8Array {
  if (h.length !== 4) throw new ProtocolError(`${name} must be 4 bytes, got ${h.length}`);
  return h;
}

/** The first 4 bytes of a lowercase or uppercase hex digest, as HELLO and END carry them. */
export function hash4FromHex(hex: string): Hash4 {
  if (!/^[0-9a-fA-F]{8}/.test(hex)) throw new ProtocolError(`not a hex digest: ${hex.slice(0, 16)}`);
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function hash4Equal(a: Hash4, b: Hash4): boolean {
  return a.length === 4 && b.length === 4 && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

export function hash4Hex(h: Hash4): string {
  return [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function writeHello(out: Uint8Array, h: Hello): void {
  out.set(hash4("libHash", h.libHash), 0);
  out[4] = byte("dictId", h.dictId);
  out.set(hash4("dictHash", h.dictHash), 5);
  out[9] = byte("protocolId", h.protocolId);
  out[10] = byte("frameMax", h.frameMax);
  out[11] = phonesByte(h.phones);
}

function phonesByte(n: number): number {
  if (!Number.isInteger(n) || n < 1 || n > 255) throw new ProtocolError(`phones must be 1-255, got ${n}`);
  return n;
}

function readHello(p: Uint8Array): Hello {
  return {
    libHash: p.slice(0, 4),
    dictId: p[4]!,
    dictHash: p.slice(5, 9),
    protocolId: p[9]!,
    frameMax: p[10]!,
    phones: Math.max(1, p[11]!),
  };
}

export function encodeHello(h: Hello): Uint8Array {
  const out = new Uint8Array(HELLO_BYTES);
  writeHello(out, h);
  return out;
}

export function decodeHello(p: Uint8Array): Hello | null {
  return p.length === HELLO_BYTES ? readHello(p) : null;
}

export function encodeHelloAck(h: HelloAck): Uint8Array {
  const out = new Uint8Array(HELLO_ACK_BYTES);
  writeHello(out, h);
  out[12] = h.ok ? 1 : 0;
  out.set(hash4("nonce", h.nonce), 13);
  return out;
}

export function decodeHelloAck(p: Uint8Array): HelloAck | null {
  if (p.length !== HELLO_ACK_BYTES) return null;
  return { ...readHello(p), ok: p[12] !== 0, nonce: p.slice(13, 17) };
}

/**
 * Whether the receiver can decode what this HELLO announces: same library and dictionary.
 * protocolId and frameMax are echoed, not compared: the receiver listens on whatever the
 * sender uses. The mismatch's error code is returned so the receiver can show which one.
 */
export function helloMismatch(theirs: Hello, ours: Pick<Hello, "libHash" | "dictId" | "dictHash">): ErrorCode | null {
  if (!hash4Equal(theirs.libHash, ours.libHash)) return ErrorCode.LIBRARY_MISMATCH;
  if (theirs.dictId !== ours.dictId || !hash4Equal(theirs.dictHash, ours.dictHash)) return ErrorCode.DICTIONARY_MISMATCH;
  return null;
}

export function encodeEnd(e: End, opts: { padded?: boolean } = {}): Uint8Array {
  if (!Number.isInteger(e.count) || e.count < 0 || e.count > MAX_STATEMENTS) {
    throw new ProtocolError(`END count must be 0-${MAX_STATEMENTS}, got ${e.count}`);
  }
  if (e.mode !== 0 && e.mode !== 1) throw new ProtocolError(`END mode must be 0 or 1, got ${String(e.mode)}`);
  const out = new Uint8Array(END_BYTES + (opts.padded ? 1 : 0));
  out[0] = e.count;
  out[1] = e.mode;
  out.set(hash4("programHash", e.programHash), 2);
  out[6] = phonesByte(e.phones);
  if (opts.padded) out[END_BYTES] = END_PAD;
  return out;
}

export function decodeEnd(p: Uint8Array): End | null {
  if ((p.length !== END_BYTES && p.length !== END_BYTES + 1) || p[0]! > MAX_STATEMENTS || p[1]! > 1) return null;
  return { count: p[0]!, mode: p[1] as EndMode, programHash: p.slice(2, 6), phones: Math.max(1, p[6]!) };
}

/**
 * NACK bitmap: ceil(count / 8) bytes, bit i set when statement i is missing. Bit i lives in
 * byte i >> 3 at bit position i & 7, least significant bit first. No missing statements
 * gives an empty bitmap, which on the wire means "resend END".
 */
export function encodeNack(missing: Iterable<number>, count: number): Uint8Array {
  if (!Number.isInteger(count) || count < 0 || count > MAX_STATEMENTS) {
    throw new ProtocolError(`NACK count must be 0-${MAX_STATEMENTS}, got ${count}`);
  }
  const out = new Uint8Array(Math.ceil(count / 8));
  let any = false;
  for (const seq of missing) {
    if (!Number.isInteger(seq) || seq < 0 || seq >= count) throw new ProtocolError(`missing seq ${seq} is outside 0-${count - 1}`);
    out[seq >> 3]! |= 1 << (seq & 7);
    any = true;
  }
  return any ? out : new Uint8Array(0);
}

/** Missing seq values in ascending order. An empty array means "resend END". */
export function decodeNack(p: Uint8Array): number[] {
  const missing: number[] = [];
  for (let i = 0; i < p.length * 8 && i < MAX_STATEMENTS; i++) {
    if (p[i >> 3]! & (1 << (i & 7))) missing.push(i);
  }
  return missing;
}

/**
 * ERROR payload: the code byte, then UTF-8 text cut to fit `maxBytes` without splitting a
 * character. The text is a hint for the log, so cutting it never loses the code.
 */
export function encodeError(e: ErrorPayload, maxBytes: number): Uint8Array {
  byte("error code", e.code);
  if (maxBytes < 1) throw new ProtocolError(`ERROR payload needs at least 1 byte, got ${maxBytes}`);
  let text = new TextEncoder().encode(e.text);
  if (text.length > maxBytes - 1) {
    let end = maxBytes - 1;
    while (end > 0 && (text[end]! & 0xc0) === 0x80) end--; // step back to a character start
    text = text.slice(0, end);
  }
  const out = new Uint8Array(1 + text.length);
  out[0] = e.code;
  out.set(text, 1);
  return out;
}

export function decodeError(p: Uint8Array): ErrorPayload | null {
  if (p.length < 1) return null;
  return { code: p[0]!, text: new TextDecoder("utf-8", { fatal: false }).decode(p.subarray(1)) };
}
