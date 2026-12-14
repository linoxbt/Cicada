// Fragmentation (SPEC §9 "Statement size"): a statement or return-path payload larger than
// one frame is split into chunks of frameMax - 6 bytes, frag 0 to 15, with `last` on the
// final chunk. More than 16 chunks is error 0x04, "statement too large".

import { ErrorCode, ProtocolError } from "./errors";
import { type Codec, type Frame, MAX_FRAGMENTS, frame, maxPayload } from "./frames";

/** Splits bytes into frame-sized chunks. Empty input is one empty chunk. */
export function fragment(bytes: Uint8Array, frameMax: number): Uint8Array[] {
  const size = maxPayload(frameMax);
  const count = Math.max(1, Math.ceil(bytes.length / size));
  if (count > MAX_FRAGMENTS) {
    throw new ProtocolError(
      `${bytes.length} bytes need ${count} fragments of ${size}; the limit is ${MAX_FRAGMENTS}`,
      ErrorCode.STATEMENT_TOO_LARGE,
    );
  }
  const out: Uint8Array[] = [];
  for (let i = 0; i < count; i++) out.push(bytes.subarray(i * size, (i + 1) * size));
  return out;
}

/** The largest payload that still fits in MAX_FRAGMENTS frames. */
export function maxFragmentedBytes(frameMax: number): number {
  return maxPayload(frameMax) * MAX_FRAGMENTS;
}

/** The frames that carry one payload: same header fields, frag 0..n-1, last on the final one. */
export function fragmentFrames(
  header: Omit<Frame, "ver" | "frag" | "last" | "payload" | "peer"> & { peer?: number },
  bytes: Uint8Array,
  frameMax: number,
): Frame[] {
  const chunks = fragment(bytes, frameMax);
  return chunks.map((payload, i) => frame({ ...header, frag: i, last: i === chunks.length - 1, payload }));
}

export interface Assembled {
  bytes: Uint8Array;
  codec: Codec;
  patch: boolean;
}

/**
 * Collects the fragments of one payload, in any order, and returns it once every fragment up
 * to the one marked `last` is present. Duplicates are ignored. A fragment that contradicts
 * what is held (a second, different `last`, or one past the known last) restarts collection
 * from that fragment: it can only come from a corrupted frame or a resend, and the newest
 * frame is the better guess. Use one instance per (session, dir, type, msgId, seq).
 */
export class FragmentBuffer {
  private parts = new Map<number, Uint8Array>();
  private lastIndex: number | null = null;
  private codec: Codec = 0;
  private patch = false;
  private done: Assembled | null = null;

  /** True once the payload has been assembled. Later fragments are then ignored. */
  get complete(): boolean {
    return this.done !== null;
  }

  /** Fragment indexes received so far, for the details sheet. */
  get received(): number {
    return this.parts.size;
  }

  /** Adds a frame's fragment. Returns the payload the first time it completes, else null. */
  add(f: Pick<Frame, "frag" | "last" | "codec" | "patch" | "payload">): Assembled | null {
    if (this.done) return null;
    if (this.parts.has(f.frag)) return null;
    const contradicts =
      (f.last && this.lastIndex !== null && this.lastIndex !== f.frag) ||
      (f.last && [...this.parts.keys()].some((k) => k > f.frag)) ||
      (!f.last && this.lastIndex !== null && f.frag > this.lastIndex);
    // A fragment in the other encoding is from a retransmission (A16): the partial payload
    // cannot be joined with it, so start over from this one.
    if (contradicts || (this.parts.size > 0 && f.codec !== this.codec)) this.reset();
    if (this.parts.size === 0) {
      this.codec = f.codec;
      this.patch = f.patch;
    }
    this.parts.set(f.frag, f.payload);
    if (f.last) this.lastIndex = f.frag;
    if (this.lastIndex === null || this.parts.size !== this.lastIndex + 1) return null;
    const chunks: Uint8Array[] = [];
    for (let i = 0; i <= this.lastIndex; i++) chunks.push(this.parts.get(i)!);
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.length;
    }
    this.done = { bytes, codec: this.codec, patch: this.patch };
    return this.done;
  }

  private reset(): void {
    this.parts.clear();
    this.lastIndex = null;
  }
}
