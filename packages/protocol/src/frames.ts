// Frame encoding and decoding (SPEC §9, A18). One frame is a 6-byte header, a payload and a
// 1-byte CRC-8, at most `frameMax` bytes long.
//
//   byte 0   ver (bits 7-6, 10 = v2) | dir (bit 5) | type (bits 4-0)
//   byte 1   session
//   byte 2   msgId
//   byte 3   seq: statement index for STMT, call id for RPC frames, otherwise a copy number
//            (0 on the first copy, A16) that receivers ignore
//   byte 4   patch (bit 7) | codec (bits 6-5) | last (bit 4) | frag (bits 3-0)
//   byte 5   peer (A18): laptop to phone, 0 = every phone and 1-254 = one phone's address;
//            phone to laptop, the sending phone's own address (1-254). 255 is never valid.
//   ...      payload, up to frameMax - 7 bytes
//   last     CRC-8 over every byte before it
//
// The spec writes FrameType as a `const enum`. It is a const object with a matching type
// here: the same `FrameType.STMT` call sites, without an enum that isolated module builds
// (Vite, esbuild) have to treat specially.

import { crc8 } from "./crc8";
import { ProtocolError } from "./errors";

export const FrameType = {
  HELLO: 0x01,
  HELLO_ACK: 0x02,
  STMT: 0x03,
  END: 0x04,
  ACK: 0x05,
  NACK: 0x06,
  // 0x07 PACK is reserved and not implemented in v1 (SPEC §9, A1). It is rejected like any
  // unknown type, so a v1 receiver never half-handles one.
  ACTION: 0x10,
  RPC_CALL: 0x11,
  RPC_RESULT: 0x12,
  ERROR: 0x1f,
} as const;
export type FrameType = (typeof FrameType)[keyof typeof FrameType];

/** Direction bit: 0 = sender (laptop) to receiver (phone), 1 = receiver to sender. */
export type Dir = 0 | 1;
export const SENDER_DIR: Dir = 0;
export const RECEIVER_DIR: Dir = 1;

/** Which direction each frame type travels in (SPEC §9 frame type table). */
export const TYPE_DIRS: Readonly<Record<FrameType, readonly Dir[]>> = {
  [FrameType.HELLO]: [0],
  [FrameType.HELLO_ACK]: [1],
  [FrameType.STMT]: [0],
  [FrameType.END]: [0],
  [FrameType.ACK]: [0, 1],
  [FrameType.NACK]: [1],
  [FrameType.ACTION]: [1],
  [FrameType.RPC_CALL]: [1],
  [FrameType.RPC_RESULT]: [0],
  [FrameType.ERROR]: [0, 1],
};

const TYPE_NAMES = new Map<number, string>(Object.entries(FrameType).map(([k, v]) => [v, k]));

export function isFrameType(n: number): n is FrameType {
  return TYPE_NAMES.has(n);
}

/** "STMT", "HELLO_ACK", ... for logs; "0x07" for a code that is not a v1 type. */
export function frameTypeName(type: number): string {
  return TYPE_NAMES.get(type) ?? `0x${type.toString(16).padStart(2, "0")}`;
}

/** Codec field: 0 raw, 1 codec A, 2 codec B. 3 is reserved and never valid. */
export type Codec = 0 | 1 | 2;
export const Codec = { RAW: 0, A: 1, B: 2 } as const satisfies Record<string, Codec>;

export interface Frame {
  ver: 2;
  dir: Dir;
  type: FrameType;
  session: number;
  msgId: number;
  seq: number;
  frag: number;
  last: boolean;
  codec: Codec;
  patch: boolean;
  /** Laptop to phone: 0 (every phone) or one phone's address. Phone to laptop: its own address. */
  peer: number;
  payload: Uint8Array;
}

export const HEADER_BYTES = 6;
export const CRC_BYTES = 1;
/** Header plus CRC: what every frame costs before its payload. */
export const FRAME_OVERHEAD = HEADER_BYTES + CRC_BYTES;
/** ggwave's variable-length limit, and so the largest frameMax the protocol accepts (A9). */
export const FRAME_LIMIT = 140;
/** Fragment index is 4 bits, so one statement or payload is at most 16 frames. */
export const MAX_FRAGMENTS = 16;

const VERSION_BITS = 0b10;
/** Downlink peer value that every phone accepts (A18). */
export const ALL_PHONES = 0;
/** Phone addresses run from 1 to 254. */
export const MIN_ADDRESS = 1;
export const MAX_ADDRESS = 254;

/** Whether `peer` is valid for a frame travelling in `dir` (A18). */
export function validPeer(dir: Dir, peer: number): boolean {
  if (!Number.isInteger(peer)) return false;
  return dir === SENDER_DIR ? peer >= 0 && peer <= MAX_ADDRESS : peer >= MIN_ADDRESS && peer <= MAX_ADDRESS;
}

/** Checks a frameMax setting: it must leave room for at least one payload byte. */
export function checkFrameMax(frameMax: number): number {
  if (!Number.isInteger(frameMax) || frameMax < FRAME_OVERHEAD + 1 || frameMax > FRAME_LIMIT) {
    throw new ProtocolError(`frameMax must be an integer from ${FRAME_OVERHEAD + 1} to ${FRAME_LIMIT}, got ${frameMax}`);
  }
  return frameMax;
}

/** Largest payload one frame can carry at this frameMax. */
export function maxPayload(frameMax: number = FRAME_LIMIT): number {
  return checkFrameMax(frameMax) - FRAME_OVERHEAD;
}

function checkByte(name: string, v: number): void {
  if (!Number.isInteger(v) || v < 0 || v > 255) throw new ProtocolError(`${name} must be a byte (0-255), got ${v}`);
}

/**
 * Encodes a frame and appends its CRC. Throws ProtocolError for any field the header cannot
 * carry, a type sent in the wrong direction, or a frame longer than frameMax, because ggwave
 * would accept the oversized frame without complaint (A9).
 */
export function encodeFrame(f: Frame, frameMax: number = FRAME_LIMIT): Uint8Array {
  checkFrameMax(frameMax);
  if (f.ver !== 2) throw new ProtocolError(`unsupported version ${String(f.ver)}`);
  if (f.dir !== 0 && f.dir !== 1) throw new ProtocolError(`dir must be 0 or 1, got ${String(f.dir)}`);
  if (!isFrameType(f.type)) throw new ProtocolError(`unknown frame type ${frameTypeName(f.type)}`);
  if (!TYPE_DIRS[f.type].includes(f.dir)) {
    throw new ProtocolError(`${frameTypeName(f.type)} cannot travel with dir ${f.dir}`);
  }
  checkByte("session", f.session);
  checkByte("msgId", f.msgId);
  checkByte("seq", f.seq);
  if (!Number.isInteger(f.frag) || f.frag < 0 || f.frag >= MAX_FRAGMENTS) {
    throw new ProtocolError(`frag must be 0-${MAX_FRAGMENTS - 1}, got ${f.frag}`);
  }
  if (f.codec !== 0 && f.codec !== 1 && f.codec !== 2) throw new ProtocolError(`codec must be 0, 1 or 2, got ${String(f.codec)}`);
  if (!validPeer(f.dir, f.peer)) {
    throw new ProtocolError(f.dir === SENDER_DIR ? `peer must be 0-${MAX_ADDRESS}, got ${f.peer}` : `a phone's address must be ${MIN_ADDRESS}-${MAX_ADDRESS}, got ${f.peer}`);
  }
  const length = FRAME_OVERHEAD + f.payload.length;
  if (length > frameMax) {
    throw new ProtocolError(`frame is ${length} bytes, over frameMax ${frameMax}`);
  }
  const out = new Uint8Array(length);
  out[0] = (VERSION_BITS << 6) | (f.dir << 5) | f.type;
  out[1] = f.session;
  out[2] = f.msgId;
  out[3] = f.seq;
  out[4] = (f.patch ? 0x80 : 0) | (f.codec << 5) | (f.last ? 0x10 : 0) | f.frag;
  out[5] = f.peer;
  out.set(f.payload, HEADER_BYTES);
  out[length - 1] = crc8(out, 0, length - 1);
  return out;
}

export type FrameRejection = "short" | "long" | "crc" | "version" | "codec" | "type" | "direction" | "peer";

export type ParseResult = { ok: true; frame: Frame } | { ok: false; reason: FrameRejection };

/**
 * Decodes received bytes and says why a frame was rejected, for the frame log and HUD.
 * Checks run cheapest first; the CRC is checked before any field is trusted.
 */
export function parseFrame(bytes: Uint8Array, frameMax: number = FRAME_LIMIT): ParseResult {
  if (bytes.length < FRAME_OVERHEAD) return { ok: false, reason: "short" };
  if (bytes.length > frameMax) return { ok: false, reason: "long" };
  if (crc8(bytes, 0, bytes.length - 1) !== bytes[bytes.length - 1]) return { ok: false, reason: "crc" };
  const b0 = bytes[0]!;
  const b4 = bytes[4]!;
  if (b0 >> 6 !== VERSION_BITS) return { ok: false, reason: "version" };
  const codec = (b4 >> 5) & 0b11;
  if (codec === 3) return { ok: false, reason: "codec" };
  const type = b0 & 0x1f;
  if (!isFrameType(type)) return { ok: false, reason: "type" };
  const dir = ((b0 >> 5) & 1) as Dir;
  if (!TYPE_DIRS[type].includes(dir)) return { ok: false, reason: "direction" };
  const peer = bytes[5]!;
  if (!validPeer(dir, peer)) return { ok: false, reason: "peer" };
  return {
    ok: true,
    frame: {
      ver: 2,
      dir,
      type,
      session: bytes[1]!,
      msgId: bytes[2]!,
      seq: bytes[3]!,
      frag: b4 & 0x0f,
      last: (b4 & 0x10) !== 0,
      codec: codec as Codec,
      patch: (b4 & 0x80) !== 0,
      peer,
      // A copy, so the frame stays valid if the caller reuses its receive buffer.
      payload: bytes.slice(HEADER_BYTES, bytes.length - CRC_BYTES),
    },
  };
}

/** SPEC §9 signature: the frame, or null on a bad CRC, version, length, codec 11, type or peer. */
export function decodeFrame(bytes: Uint8Array, frameMax: number = FRAME_LIMIT): Frame | null {
  const r = parseFrame(bytes, frameMax);
  return r.ok ? r.frame : null;
}

/**
 * A frame with every optional field at its usual value, for building frames tersely. `peer`
 * defaults to every phone (0) going down and to address 1 coming up.
 */
export function frame(fields: Pick<Frame, "dir" | "type" | "session" | "msgId"> & Partial<Omit<Frame, "ver">>): Frame {
  return {
    ver: 2,
    seq: 0,
    peer: fields.dir === SENDER_DIR ? ALL_PHONES : MIN_ADDRESS,
    frag: 0,
    last: true,
    codec: 0,
    patch: false,
    payload: new Uint8Array(0),
    ...fields,
  };
}
