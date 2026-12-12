// Codec A (SPEC §10 step 4): raw deflate with the shared preset dictionary, falling back to
// the raw UTF-8 bytes whenever deflate does not make them smaller. The frame's codec field
// says which one a payload is (0 raw, 1 codec A).
//
// Statements are minified before they get here; return-path JSON is minified by
// JSON.stringify. Decoding never throws: corrupt input gives null, so the caller can drop the
// statement and let NACK recover it.

import { deflateRaw, inflateRaw } from "pako";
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

export function decodeBytes(bytes: Uint8Array, codec: number, dict: Uint8Array = DICT): Uint8Array | null {
  if (codec === Codec.RAW) return bytes;
  if (codec !== Codec.A) return null; // codec B is a stretch goal and not built
  try {
    const out = inflateRaw(bytes, { dictionary: dict });
    return out instanceof Uint8Array ? out : null;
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

export function decodeJson(bytes: Uint8Array, codec: number, dict: Uint8Array = DICT): unknown {
  const text = decodeA(bytes, codec, dict);
  if (text === null) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
