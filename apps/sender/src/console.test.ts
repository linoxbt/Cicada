// The console's turn flow with the server faked at fetch: what it sends, what it shows, and that
// it never locks up. The loopback link runs the real link engines and an in-page phone.

import { library } from "@cicada/library";
import { libraryHash } from "@cicada/library/hash";
import { DICT_ID, DICT_SHA256 } from "@cicada/protocol";
import { DEFAULT_AUDIO_CONFIG } from "@cicada/transport-audio/config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Health, SenderConsole } from "./console";

const PROGRAM = 'root = Stack([hdr, msg])\nhdr = CardHeader("Ward 4", "Flood relief")\nmsg = TextContent("Hello")';

type Reply = { status?: number; events?: Array<{ event: string; data: unknown }>; text?: string };

let turns: Array<Record<string, unknown>>;
let nextTurn: Reply;
let consoles: SenderConsole[];

function sse(events: Array<{ event: string; data: unknown }>): Response {
  const body = events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

beforeEach(async () => {
  turns = [];
  consoles = [];
  nextTurn = { events: [] };
  const { sha256 } = await libraryHash(library.toJSONSchema());
  const health: Health = { ok: true, model: "test", replay: false, libraryHash: sha256, dictId: DICT_ID, dictHash: DICT_SHA256, link: DEFAULT_AUDIO_CONFIG };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/health")) return Response.json(health);
    if (url.endsWith("/api/turn")) {
      turns.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (nextTurn.status) return new Response(nextTurn.text ?? "", { status: nextTurn.status });
      return sse(nextTurn.events ?? []);
    }
    return new Response("not found", { status: 404 });
  });
});

afterEach(() => {
  for (const c of consoles) c.dispose();
  vi.unstubAllGlobals();
});

async function ready(): Promise<SenderConsole> {
  const c = new SenderConsole();
  consoles.push(c);
  await c.init();
  return c;
}

const until = async (ok: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
};

describe("SenderConsole turns", () => {
  it("sends the prompt with the phone's program and session, and the phone gets the screen", async () => {
    const c = await ready();
    nextTurn = { events: [{ event: "delta", data: { text: PROGRAM } }, { event: "done", data: { mode: "full", ms: 1200, tokensOut: 40 } }] };
    await c.sendPrompt("Register a household");
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ user: { text: "Register a household" }, program: "" });
    expect(typeof turns[0]!.sessionId).toBe("string");
    const s = c.snapshot();
    expect(s.busy).toBe(false);
    expect(s.error).toBeNull();
    expect(s.turns.map((t) => t.detail).join("\n")).toMatch(/full · 3 stmts/);
    await until(() => c.snapshot().synced);
    expect(c.snapshot().synced).toBe(true);
  });

  it("warns when the model ran out of tokens", async () => {
    const c = await ready();
    nextTurn = { events: [{ event: "delta", data: { text: PROGRAM } }, { event: "done", data: { mode: "full", ms: 900, tokensOut: 2048, truncated: true } }] };
    await c.sendPrompt("Register a household");
    expect(c.snapshot().error).toMatch(/ran out of tokens/);
    expect(c.snapshot().busy).toBe(false);
  });

  it("shows a server error and takes the next prompt", async () => {
    const c = await ready();
    nextTurn = { status: 500, text: "boom" };
    await c.sendPrompt("first");
    expect(c.snapshot().error).toMatch(/server answered 500/);
    expect(c.snapshot().busy).toBe(false);
    nextTurn = { events: [{ event: "error", data: { code: "model_error", message: "no reply" } }] };
    await c.sendPrompt("second");
    expect(turns).toHaveLength(2);
    expect(c.snapshot().error).toBe("model_error: no reply");
    expect(c.snapshot().busy).toBe(false);
  });
});
