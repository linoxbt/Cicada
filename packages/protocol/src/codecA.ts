// Codec A (SPEC §10 step 4): raw deflate with the shared preset dictionary, falling back to
// the raw UTF-8 bytes whenever deflate does not make them smaller. The frame's codec field
// says which one a payload is (0 raw, 1 codec A).
//
// Statements are minified before they get here; return-path JSON is minified by
// JSON.stringify. Decoding never throws: corrupt input gives null, so the caller can drop the
// statement and let NACK recover it.

import { Inflate, deflateRaw } from "pako";
import { DICT } from "./dict.generated";
import { Codec } from "./frames";

export interface Encoded {
  bytes: Uint8Array;
  codec: typeof Codec.RAW | typeof Codec.A;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** Smaller of raw and deflated, with the codec that tells them apart. */
export function encodeBytes(raw: Uint8Array, dict: Uint8Array = DICT): Encoded {
  const z = deflateRaw(raw, { level: 9, dictionary: dict });
  return z.length < raw.length ? { bytes: z, codec: Codec.A } : { bytes: raw, codec: Codec.RAW };
}

/**
 * The same payload in both encodings, the smaller first (A16). A retransmission alternates
 * between them, because a frame whose sound fails in a room tends to fail again identically:
 * other bytes make other tones. The codec field tells the receiver which one it got.
 */
export function encodeBytesVariants(raw: Uint8Array, dict: Uint8Array = DICT): [Encoded, Encoded] {
  const z = deflateRaw(raw, { level: 9, dictionary: dict });
  const a: Encoded = { bytes: z, codec: Codec.A };
  const r: Encoded = { bytes: raw, codec: Codec.RAW };
  return z.length < raw.length ? [a, r] : [r, a];
}

/**
 * The most a payload may inflate to. A statement or a tool result is a few hundred bytes; a
 * crafted deflate stream can expand about a thousandfold, so decoding stops past this.
 */
export const MAX_DECODED_BYTES = 64 * 1024;

class TooLarge extends Error {}

export function decodeBytes(bytes: Uint8Array, codec: number, dict: Uint8Array = DICT, max = MAX_DECODED_BYTES): Uint8Array | null {
  if (codec === Codec.RAW) return bytes.length <= max ? bytes : null;
  if (codec !== Codec.A) return null; // codec B is a stretch goal and not built
  try {
    const inf = new Inflate({ raw: true, dictionary: dict, chunkSize: 4096 });
    const parts: Uint8Array[] = [];
    let total = 0;
    inf.onData = (chunk: Uint8Array) => {
      total += chunk.length;
      if (total > max) throw new TooLarge();
      parts.push(chunk);
    };
    inf.push(bytes, true);
    if (inf.err || !inf.ended) return null;
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  } catch {
    return null;
  }
}

/** One minified statement. SPEC §10 names it encodeA; it returns the frame codec number. */
export function encodeA(stmt: string, dict: Uint8Array = DICT): Encoded {
  return encodeBytes(encoder.encode(stmt), dict);
}

/** Inverse of encodeA. Null on corrupt data or bytes that are not valid UTF-8. */
export function decodeA(bytes: Uint8Array, codec: number, dict: Uint8Array = DICT): string | null {
  const raw = decodeBytes(bytes, codec, dict);
  if (raw === null) return null;
  try {
    return decoder.decode(raw);
  } catch {
    return null;
  }
}

/** A return-path payload (ACTION, RPC_CALL, RPC_RESULT) as minified JSON through codec A. */
export function encodeJson(value: unknown, dict: Uint8Array = DICT): Encoded {
  return encodeA(JSON.stringify(value), dict);
}

/** Both encodings of a statement, the smaller (what encodeA returns) first (A16). */
export function encodeAVariants(stmt: string, dict: Uint8Array = DICT): [Encoded, Encoded] {
  return encodeBytesVariants(encoder.encode(stmt), dict);
}

/** Both encodings of a return-path payload, the smaller first (A16). */
export function encodeJsonVariants(value: unknown, dict: Uint8Array = DICT): [Encoded, Encoded] {
  return encodeAVariants(JSON.stringify(value), dict);
}

export function decodeJson(bytes: Uint8Array, codec: number, dict: Uint8Array = DICT): unknown {
  const text = decodeA(bytes, codec, dict);
  if (text === null) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
