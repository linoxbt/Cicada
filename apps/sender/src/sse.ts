// A small SSE reader over fetch (EventSource cannot POST). Parses `event:` / `data:` blocks.

export interface SseEvent {
  event: string;
  data: string;
}

/** No bytes for this long: the stream is taken as dead (the server sends at least every token). */
export const SSE_IDLE_MS = 60_000;

export class StreamStalledError extends Error {
  constructor(ms: number) {
    super(`the server sent nothing for ${Math.round(ms / 1000)} s`);
    this.name = "StreamStalledError";
  }
}

/**
 * Yields the stream's events. Stops when `signal` aborts, and throws StreamStalledError when
 * nothing arrives for `idleMs`, so a stalled connection cannot hold the console forever.
 */
export async function* readSse(res: Response, signal?: AbortSignal, idleMs = SSE_IDLE_MS): AsyncIterable<SseEvent> {
  if (!res.body) return;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  const onAbort = () => void reader.cancel().catch(() => {});
  signal?.addEventListener("abort", onAbort);
  let buf = "";
  try {
    for (;;) {
      if (signal?.aborted) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stalled = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new StreamStalledError(idleMs)), idleMs);
      });
      let step: ReadableStreamReadResult<string>;
      try {
        step = await Promise.race([reader.read(), stalled]);
      } catch (err) {
        if (err instanceof StreamStalledError) void reader.cancel().catch(() => {});
        throw err;
      } finally {
        clearTimeout(timer);
      }
      if (signal?.aborted) return;
      const { value, done } = step;
      if (done) break;
      buf += value;
      let i: number;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(buf[i] === "\r" ? i + 4 : i + 2);
        const ev = parseBlock(block);
        if (ev) yield ev;
      }
    }
    const tail = parseBlock(buf);
    if (tail) yield tail;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    try {
      reader.releaseLock();
    } catch {
      // a read still pending on a cancelled stream
    }
  }
}

function parseBlock(block: string): SseEvent | null {
  let event = "message";
  const data: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  return data.length ? { event, data: data.join("\n") } : null;
}
