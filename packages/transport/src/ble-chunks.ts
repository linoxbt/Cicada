// Bluetooth LE chunks (A18). A GATT write or notification carries 20 bytes unless both ends
// agree a larger MTU, and Web Bluetooth cannot tell the page what was agreed. So every frame
// is cut into chunks that fit the smallest MTU:
//
//   byte 0  flags and counter: bit 7 first chunk, bit 6 last chunk, bits 0-5 chunk counter
//   byte 1  stream: a random id (1-255) per sender, so the laptop can pull apart chunks of
//           phones that write at the same time
//   2..     up to CHUNK_PAYLOAD bytes of the frame
//
// A chunk that arrives out of turn (a counter gap, a middle chunk with no first) drops that
// frame; the link above recovers it, as it recovers a frame lost over sound.

export const BLE_CHUNK_BYTES = 20;
export const BLE_CHUNK_HEADER = 2;
export const BLE_CHUNK_PAYLOAD = BLE_CHUNK_BYTES - BLE_CHUNK_HEADER;

const FIRST = 0x80;
const LAST = 0x40;
const COUNTER = 0x3f;

/** Cuts a frame into chunks. `counter` is the sender's running chunk counter; returns the next. */
export function chunkFrame(frame: Uint8Array, stream: number, counter: number): { chunks: Uint8Array[]; counter: number } {
  if (stream < 1 || stream > 255) throw new Error(`stream must be 1-255, got ${stream}`);
  if (frame.length === 0) throw new Error("empty frame");
  const chunks: Uint8Array[] = [];
  let c = counter & COUNTER;
  for (let at = 0; at < frame.length; at += BLE_CHUNK_PAYLOAD) {
    const part = frame.subarray(at, at + BLE_CHUNK_PAYLOAD);
    const out = new Uint8Array(BLE_CHUNK_HEADER + part.length);
    out[0] = (at === 0 ? FIRST : 0) | (at + BLE_CHUNK_PAYLOAD >= frame.length ? LAST : 0) | c;
    out[1] = stream;
    out.set(part, BLE_CHUNK_HEADER);
    chunks.push(out);
    c = (c + 1) & COUNTER;
  }
  return { chunks, counter: c };
}

interface Partial {
  parts: Uint8Array[];
  next: number;
  at: number;
}

/** Puts frames back together, one partial frame per stream. */
export class Reassembler {
  private readonly open = new Map<number, Partial>();
  /** Chunks thrown away: out of turn, or the rest of a frame that lost one. */
  dropped = 0;

  constructor(
    private readonly maxFrame = 256,
    /** A partial frame older than this is forgotten (a phone that left mid-frame). */
    private readonly staleMs = 10_000,
  ) {}

  /** Feeds one chunk; returns the frame it completes, or null. */
  push(chunk: Uint8Array, now = Date.now()): Uint8Array | null {
    if (chunk.length < BLE_CHUNK_HEADER + 1) {
      this.dropped++;
      return null;
    }
    const flags = chunk[0]!;
    const stream = chunk[1]!;
    const counter = flags & COUNTER;
    const body = chunk.subarray(BLE_CHUNK_HEADER);
    let p = this.open.get(stream);
    if (flags & FIRST) {
      if (p) this.dropped += p.parts.length;
      p = { parts: [], next: counter, at: now };
      this.open.set(stream, p);
    } else if (!p || p.next !== counter || now - p.at > this.staleMs) {
      if (p) this.open.delete(stream);
      this.dropped++;
      return null;
    }
    p.parts.push(body.slice());
    p.next = (counter + 1) & COUNTER;
    p.at = now;
    const size = p.parts.reduce((n, x) => n + x.length, 0);
    if (size > this.maxFrame) {
      this.open.delete(stream);
      this.dropped += p.parts.length;
      return null;
    }
    if (!(flags & LAST)) return null;
    this.open.delete(stream);
    const out = new Uint8Array(size);
    let at = 0;
    for (const x of p.parts) {
      out.set(x, at);
      at += x.length;
    }
    return out;
  }
}

/** A stream id for one sender: random, so two phones are unlikely to share one. */
export function randomStream(random: () => number = Math.random): number {
  return 1 + Math.floor(random() * 255);
}
