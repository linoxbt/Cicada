import { describe, expect, it } from "vitest";
import { StreamStalledError, readSse } from "./sse";

function streamed(chunks: string[], holdOpen: boolean): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const x of chunks) c.enqueue(new TextEncoder().encode(x));
      if (!holdOpen) c.close();
    },
  });
  return new Response(body);
}

describe("readSse", () => {
  it("parses events, including one split across chunks and a CRLF stream", async () => {
    const out = [];
    for await (const e of readSse(streamed(["event: delta\ndata: {\"t\":1}\n", "\nevent: done\r\ndata: x\r\n\r\n"], false))) out.push(e);
    expect(out).toEqual([
      { event: "delta", data: '{"t":1}' },
      { event: "done", data: "x" },
    ]);
  });

  it("throws when the server goes silent, instead of waiting forever", async () => {
    const out: string[] = [];
    const run = async () => {
      for await (const e of readSse(streamed(["event: delta\ndata: a\n\n"], true), undefined, 50)) out.push(e.data);
    };
    await expect(run()).rejects.toBeInstanceOf(StreamStalledError);
    expect(out).toEqual(["a"]);
  });

  it("stops at once when aborted", async () => {
    const abort = new AbortController();
    const out: string[] = [];
    setTimeout(() => abort.abort(), 20);
    const t0 = Date.now();
    for await (const e of readSse(streamed(["data: a\n\n"], true), abort.signal, 10_000)) out.push(e.data);
    expect(out).toEqual(["a"]);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
