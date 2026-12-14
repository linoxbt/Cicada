// Keeps the byte examples in docs/PROTOCOL.md true: each is rebuilt from the code here.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FrameType, decodeFrame, encodeFrame, frame } from "./frames";
import { decodeNack, encodeNack } from "./payloads";

const doc = readFileSync(new URL("../../../docs/PROTOCOL.md", import.meta.url), "utf8");

function example(name: string): Uint8Array {
  const m = new RegExp(`<!-- frame:${name} -->\\s*\`\`\`\\n([\\s\\S]*?)\`\`\``).exec(doc);
  if (!m) throw new Error(`docs/PROTOCOL.md has no frame:${name} example`);
  return Uint8Array.from(m[1]!.trim().split(/\s+/).map((h) => parseInt(h, 16)));
}

describe("docs/PROTOCOL.md examples", () => {
  it("STMT frame", () => {
    const text = 'hdr=CardHeader("Register household","Flood relief, Ward 4")';
    const bytes = encodeFrame(frame({ dir: 0, type: FrameType.STMT, session: 0x5a, msgId: 1, seq: 1, payload: new TextEncoder().encode(text) }), 120);
    expect([...example("stmt")]).toEqual([...bytes]);
    expect(bytes).toHaveLength(66);
    expect(new TextDecoder().decode(decodeFrame(example("stmt"))!.payload)).toBe(text);
  });

  it("NACK frame", () => {
    const bytes = encodeFrame(frame({ dir: 1, type: FrameType.NACK, session: 0x5a, msgId: 1, peer: 7, payload: encodeNack([3, 9], 14) }), 120);
    expect([...example("nack")]).toEqual([...bytes]);
    expect(decodeNack(decodeFrame(example("nack"))!.payload)).toEqual([3, 9]);
  });
});
