// The real OpenAI SDK path (nebiusStreamer) against a local OpenAI-compatible server: request
// shape, streamed deltas, usage, and the retry on a 429. No network and no real key needed.

import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { complete, createNebiusClient, nebiusStreamer } from "./model";

interface Seen {
  auth: string | undefined;
  body: Record<string, unknown>;
}

let server: Server;
let baseURL = "";
const seen: Seen[] = [];
let failNext = 0;

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let s = "";
    req.on("data", (c: Buffer) => (s += c.toString()));
    req.on("end", () => resolve(s));
  });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    if (req.url?.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "model-b", object: "model" }, { id: "model-a", object: "model" }] }));
      return;
    }
    const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
    seen.push({ auth: req.headers.authorization, body });
    if (failNext > 0) {
      failNext--;
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "slow down" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: object, extra: object = {}) =>
      res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason: null }], ...extra })}\n\n`);
    chunk({ role: "assistant", content: "" });
    chunk({ content: "root = Stack([t])\n" });
    chunk({ content: 't = TextContent("hi")' });
    res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: body.model, choices: [], usage: { prompt_tokens: 6000, completion_tokens: 12, total_tokens: 6012 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("nebiusStreamer over HTTP", () => {
  it("sends the spec's request and streams text and usage back", async () => {
    seen.length = 0;
    const client = createNebiusClient({ NEBIUS_API_KEY: "test-key", NEBIUS_BASE_URL: baseURL });
    const r = await complete(nebiusStreamer(client), { model: "model-a", system: "SYS", messages: [{ role: "user", content: "hello" }], maxTokens: 900 });
    expect(r).toMatchObject({ text: 'root = Stack([t])\nt = TextContent("hi")', tokensIn: 6000, tokensOut: 12, attempts: 1 });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.auth).toBe("Bearer test-key");
    expect(seen[0]?.body).toMatchObject({
      model: "model-a",
      temperature: 0.2,
      max_tokens: 900,
      stream: true,
      stream_options: { include_usage: true },
      messages: [{ role: "system", content: "SYS" }, { role: "user", content: "hello" }],
    });
  });

  it("retries one 429 itself (the SDK's own retries are off)", async () => {
    seen.length = 0;
    failNext = 1;
    const client = createNebiusClient({ NEBIUS_API_KEY: "test-key", NEBIUS_BASE_URL: baseURL });
    const r = await complete(nebiusStreamer(client), { model: "m", system: "s", messages: [], maxTokens: 300 }, { limits: { retryDelayMs: 10 } });
    expect(r.attempts).toBe(2);
    expect(seen).toHaveLength(2);
  });

  it("lists model ids", async () => {
    const client = createNebiusClient({ NEBIUS_API_KEY: "test-key", NEBIUS_BASE_URL: baseURL });
    const ids: string[] = [];
    for await (const m of client.models.list()) ids.push(m.id);
    expect(ids.sort()).toEqual(["model-a", "model-b"]);
  });
});
