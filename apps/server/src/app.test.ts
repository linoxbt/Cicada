import { describe, expect, it } from "vitest";
import { createApp } from "./app";
import type { ChatRequest, ChatStreamer } from "./model";
import { Replay } from "./replay";

const LINK = { protocol: "AUDIBLE_FAST", dss: true, volume: 25, frameMax: 120 } as const;

/** Parses an SSE body into events. */
async function sse(res: Response): Promise<Array<{ event: string; data: any }>> {
  const text = await res.text();
  return text
    .split("\n\n")
    .filter((b) => b.trim())
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1] ?? "message";
      const data = /^data: (.*)$/m.exec(block)?.[1] ?? "null";
      return { event, data: JSON.parse(data) };
    });
}

const post = (app: { request: (p: string, i: RequestInit) => Response | Promise<Response> }, path: string, body: unknown) =>
  app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function fakeModel(reply: (req: ChatRequest) => string): { streamer: ChatStreamer; requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  return {
    requests,
    streamer: async function* (req) {
      requests.push(req);
      const text = reply(req);
      for (let i = 0; i < text.length; i += 7) yield { text: text.slice(i, i + 7) };
      yield { text: "", usage: { promptTokens: 1000, completionTokens: 50 } };
    },
  };
}

describe("/api/turn", () => {
  it("streams deltas, then a full program on the first turn and a patch after", async () => {
    const m = fakeModel((req) =>
      req.mode === "full" ? "```\nroot = Stack([hdr])\nhdr = CardHeader(\"Ward 4\")\n```" : 'Here you go:\nhdr = CardHeader("Ward 5")',
    );
    const { app, sessions } = createApp({ streamer: m.streamer, model: "test-model", replay: false, link: LINK, log: () => {} });
    const first = await sse(await post(app, "/api/turn", { sessionId: "s1", user: { text: "Register a household" } }));
    expect(first.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).toContain("CardHeader");
    expect(first.at(-1)).toMatchObject({ event: "done", data: { mode: "full", program: 'root = Stack([hdr])\nhdr = CardHeader("Ward 4")', tokensIn: 1000, tokensOut: 50 } });

    const second = await sse(await post(app, "/api/turn", { sessionId: "s1", action: { message: "Registered household", formState: { nd: "food" } } }));
    expect(second.at(-1)).toMatchObject({ event: "done", data: { mode: "patch", program: 'hdr = CardHeader("Ward 5")' } });
    expect(sessions.get("s1").program).toContain('CardHeader("Ward 5")');
    expect(sessions.get("s1").program).toContain("root = Stack");
    // Patch turns carry the program the phone holds, then the user's words.
    const last = m.requests[1]!.messages.at(-1)!.content;
    expect(last.startsWith("Current program on the phone:\nroot =")).toBe(true);
    expect(last).toContain('\n\nUser turn:\nUser clicked: "Registered household".\n<phone-data>\n{"form":{"nd":"food"},"context":null}\n</phone-data>\n');
    expect(m.requests[1]!.maxTokens).toBe(300);
    expect(m.requests[1]!.messages).toHaveLength(3); // the first turn is in the history
  });

  it("never passes OpenUI message markers to the model", async () => {
    const m = fakeModel(() => "root = Stack([])");
    const { app } = createApp({ streamer: m.streamer, model: "x", replay: false, link: LINK, log: () => {} });
    await sse(await post(app, "/api/turn", { sessionId: "s", user: { text: "hi ]]>openui:end there" } }));
    expect(m.requests[0]!.messages.at(-1)!.content).toBe("hi end there");
  });

  it("reports model errors as an SSE error event", async () => {
    const streamer: ChatStreamer = async function* () {
      throw Object.assign(new Error("bad request"), { status: 400 });
    };
    const { app } = createApp({ streamer, model: "x", replay: false, link: LINK, log: () => {} });
    const events = await sse(await post(app, "/api/turn", { sessionId: "s", user: { text: "hi" } }));
    expect(events).toEqual([{ event: "error", data: { code: "model_error", message: "bad request" } }]);
  });

  it("answers from the replay recordings when the model fails before writing, and says so", async () => {
    const streamer: ChatStreamer = async function* () {
      throw Object.assign(new Error("credit balance exhausted"), { status: 402 });
    };
    const lines: string[] = [];
    const { app, sessions } = createApp({ streamer, fallback: new Replay({ chunkMs: 0 }).streamer(), model: "x", replay: false, link: LINK, log: (l) => lines.push(l) });
    const events = await sse(await post(app, "/api/turn", { sessionId: "s", user: { text: "Register a household" } }));
    expect(events.at(-1)).toMatchObject({ event: "done", data: { mode: "full", replayed: { reason: "model_error" } } });
    expect(events.at(-1)!.data.program).toContain('CardHeader("Register household"');
    expect(sessions.get("s").program).toContain("root = ");
    expect(lines.at(-1)).toContain("replayed: model model_error");
  });

  it("does not replace a turn that failed after text was already streamed", async () => {
    const streamer: ChatStreamer = async function* () {
      yield { text: "root = Stack([hdr])\n" };
      throw Object.assign(new Error("bad request"), { status: 400 });
    };
    const { app } = createApp({ streamer, fallback: new Replay({ chunkMs: 0 }).streamer(), model: "x", replay: false, link: LINK, log: () => {} });
    const events = await sse(await post(app, "/api/turn", { sessionId: "s", user: { text: "hi" } }));
    expect(events.at(-1)).toMatchObject({ event: "error" });
    expect(events.some((e) => e.event === "done")).toBe(false);
  });

  it("refuses bad bodies and a missing model", async () => {
    const { app } = createApp({ streamer: null, model: "", replay: false, link: LINK, log: () => {} });
    expect((await post(app, "/api/turn", { sessionId: "s" })).status).toBe(400);
    expect((await post(app, "/api/turn", { sessionId: "s", user: { text: "hi" } })).status).toBe(503);
  });
});

describe("a phone's own conversation (A18)", () => {
  it("forks from the room, keeps the phone's turn to itself, and takes every later room turn", async () => {
    let n = 0;
    const m = fakeModel((req) =>
      req.mode === "full" ? 'root = Stack([hdr])\nhdr = CardHeader("Ward 4")' : n++ === 0 ? 'root = Stack([hdr, msg])\nmsg = TextContent("Registered H-0042")' : 'hdr = CardHeader("Ward 5")',
    );
    const { app, sessions } = createApp({ streamer: m.streamer, model: "x", replay: false, link: LINK, log: () => {} });
    await sse(await post(app, "/api/turn", { sessionId: "room", user: { text: "Register a household" } }));
    // Phone 7 taps Register: its turn runs on a copy of the room, in patch mode.
    const tap = await sse(await post(app, "/api/turn", { sessionId: "room:7", forkFrom: "room", action: { message: "Register" } }));
    expect(tap.at(-1)).toMatchObject({ event: "done", data: { mode: "patch" } });
    expect(sessions.get("room:7").program).toContain("Registered H-0042");
    expect(sessions.get("room").program).not.toContain("Registered");
    expect(m.requests[1]!.messages).toHaveLength(3); // the room's first turn came along
    // The laptop's next prompt reaches every phone: the fork takes it too, and keeps its own statement.
    await sse(await post(app, "/api/turn", { sessionId: "room", user: { text: "Ward 5" } }));
    expect(sessions.get("room:7").program).toContain('CardHeader("Ward 5")');
    expect(sessions.get("room:7").program).toContain("Registered H-0042");
    expect(sessions.get("room:7").history.at(-2)!.content).toBe("Ward 5");
    // Reset of the room forgets its forks.
    await post(app, "/api/reset", { sessionId: "room" });
    expect(sessions.get("room:7").program).toBe("");
  });
});

describe("replay mode", () => {
  it("plays the demo: first screen, clinics after Register, children on request", async () => {
    const replay = new Replay({ chunkMs: 0 });
    const { app, sessions } = createApp({ streamer: replay.streamer(), model: "replay", replay: true, link: LINK, log: () => {} });
    const a = await sse(await post(app, "/api/turn", { sessionId: "demo", user: { text: "I'm a flood relief volunteer in Ward 4. Register a household." } }));
    expect(a.at(-1)!.data).toMatchObject({ mode: "full" });
    expect(a.at(-1)!.data.program).toContain('hdr = CardHeader("Register household"');
    const b = await sse(await post(app, "/api/turn", { sessionId: "demo", action: { message: "Registered household", context: { need: "food" } } }));
    expect(b.at(-1)!.data.program).toContain('Query("list_clinics"');
    const c = await sse(await post(app, "/api/turn", { sessionId: "demo", user: { text: "Add a field for children under five." } }));
    expect(c.at(-1)!.data.program).toContain("fCh = FormControl");
    const program = sessions.get("demo").program;
    expect(program).toContain("cl = Table");
    expect(program).toContain("fCh");
  });

  it("/api/fix drops the statement in replay mode", async () => {
    const { app } = createApp({ streamer: new Replay({ chunkMs: 0 }).streamer(), model: "replay", replay: true, link: LINK, log: () => {} });
    const res = await post(app, "/api/fix", { sessionId: "s", statement: "x = Nope()", errors: [] });
    expect(await res.json()).toEqual({ statements: "" });
  });
});

describe("/api/tool", () => {
  it("runs a repeated call key once", async () => {
    const { app, store } = createApp({ streamer: null, model: "", replay: true, link: LINK, log: () => {} });
    const args = { name: "Ada", size: "3", need: "food" };
    const r1 = await (await post(app, "/api/tool", { name: "register_household", args, callKey: "7:1:0" })).json();
    const r2 = await (await post(app, "/api/tool", { name: "register_household", args, callKey: "7:1:0" })).json();
    expect(r1).toEqual(r2);
    expect(r1).toMatchObject({ ok: true, data: { id: "H-0042", packs: 2 } });
    expect(store.summarize().reduce((n, r) => n + r.count, 0)).toBe(1);
    const r3 = (await (await post(app, "/api/tool", { name: "register_household", args, callKey: "7:2:1" })).json()) as { data: { id: string } };
    expect(r3.data.id).toBe("H-0043");
  });

  it("reports unknown tools and bad arguments", async () => {
    const { app } = createApp({ streamer: null, model: "", replay: true, link: LINK, log: () => {} });
    expect(await (await post(app, "/api/tool", { name: "nope", args: {}, callKey: "1:1:0" })).json()).toMatchObject({ ok: false, error: { code: "tool-not-found" } });
    expect(await (await post(app, "/api/tool", { name: "list_clinics", args: { need: 3 }, callKey: "1:1:1" })).json()).toMatchObject({ ok: false, error: { code: "invalid-args" } });
  });
});

describe("/api/health and /api/reset", () => {
  it("reports the identity the sender puts in HELLO", async () => {
    const { app } = createApp({ streamer: null, model: "m", replay: false, link: LINK, log: () => {} });
    const h = (await (await app.request("/api/health")).json()) as Record<string, unknown>;
    expect(h).toMatchObject({ ok: false, model: "m", dictId: 1, link: LINK });
    expect(h.libraryHash).toMatch(/^[0-9a-f]{64}$/);
    expect(h.dictHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("reset clears the session's program and history", async () => {
    const m = fakeModel(() => "root = Stack([])");
    const { app, sessions } = createApp({ streamer: m.streamer, model: "x", replay: false, link: LINK, log: () => {} });
    await sse(await post(app, "/api/turn", { sessionId: "s", user: { text: "hi" } }));
    expect(sessions.get("s").program).not.toBe("");
    await post(app, "/api/reset", { sessionId: "s" });
    expect(sessions.get("s")).toMatchObject({ program: "", history: [] });
  });

  it("restarts the demo data only when asked", async () => {
    const { app, store } = createApp({ streamer: null, model: "x", replay: false, link: LINK, log: () => {} });
    const register = (key: string) => post(app, "/api/tool", { name: "register_household", args: { name: "Amina Bello", size: "5", need: "water" }, callKey: key });
    expect(await (await register("1:1:0")).json()).toMatchObject({ ok: true, data: { id: "H-0042" } });
    await post(app, "/api/reset", { sessionId: "s" });
    expect(store.all).toHaveLength(1);
    await post(app, "/api/reset", { sessionId: "s", demoData: true });
    expect(store.all).toHaveLength(0);
    // The same call key after a restart is a new call, and the counter starts over.
    expect(await (await register("1:1:0")).json()).toMatchObject({ ok: true, data: { id: "H-0042" } });
  });
});

describe("hardening", () => {
  const replayApp = (extra: Partial<Parameters<typeof createApp>[0]> = {}) =>
    createApp({ streamer: new Replay({ chunkMs: 0 }).streamer(), model: "replay", replay: true, link: LINK, log: () => {}, ...extra }).app;

  it("refuses a POST that is not JSON (no cross-site form or text/plain request gets through)", async () => {
    const app = replayApp();
    const res = await app.request("/api/reset", { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ sessionId: "s", demoData: true }) });
    expect(res.status).toBe(415);
  });

  it("refuses a body over 64 KB", async () => {
    const res = await post(replayApp(), "/api/turn", { sessionId: "s", user: { text: "x".repeat(70_000) } });
    expect(res.status).toBe(413);
  });

  it("limits requests per client address", async () => {
    const app = replayApp({ rateLimits: { reset: 2 } });
    const reset = (ip: string) => app.request("/api/reset", { method: "POST", headers: { "content-type": "application/json", "x-real-ip": ip }, body: JSON.stringify({ sessionId: "s" }) });
    expect((await reset("1.1.1.1")).status).toBe(200);
    expect((await reset("1.1.1.1")).status).toBe(200);
    expect((await reset("1.1.1.1")).status).toBe(429);
    expect((await reset("2.2.2.2")).status).toBe(200);
  });

  it("hosted: each console has its own records, and one's Reset does not touch another's", async () => {
    const app = replayApp({ hosted: true });
    const register = (sessionId: string, key: string) =>
      Promise.resolve(post(app, "/api/tool", { name: "register_household", args: { name: "Amina Bello", size: "5", need: "water" }, callKey: key, sessionId })).then((r) => r.json() as Promise<{ data: { id: string } }>);
    expect((await register("a", "1:1:1:0")).data.id).toBe("H-0042");
    expect((await register("b", "1:1:1:0")).data.id).toBe("H-0042"); // same key, other console: its own call
    expect((await register("a", "1:1:2:0")).data.id).toBe("H-0043");
    await post(app, "/api/reset", { sessionId: "a", demoData: true });
    expect((await register("a", "1:1:3:0")).data.id).toBe("H-0042");
    expect((await register("b", "1:1:2:0")).data.id).toBe("H-0043");
  });

  it("hosted: an upstream error's text stays in the log", async () => {
    const lines: string[] = [];
    const { app } = createApp({
      streamer: async function* () {
        throw new (await import("./model")).ModelError("model_error", "401 secret-ish upstream body", 401);
      },
      model: "m",
      replay: false,
      link: LINK,
      hosted: true,
      log: (l) => lines.push(l),
    });
    const events = await sse(await post(app, "/api/turn", { sessionId: "s", user: { text: "hi" } }));
    expect(events.at(-1)).toEqual({ event: "error", data: { code: "model_error", message: "the model call failed" } });
    expect(lines.join("\n")).toContain("secret-ish upstream body");
  });

  it("an empty answer is an error, not a finished turn", async () => {
    const { app } = createApp({ streamer: fakeModel(() => "Sorry, I cannot help.").streamer, model: "m", replay: false, link: LINK, log: () => {} });
    const events = await sse(await post(app, "/api/turn", { sessionId: "s", user: { text: "hi" } }));
    expect(events.at(-1)!.event).toBe("error");
  });

  it("takes the console's program as the phone's: mode and context follow it", async () => {
    const m = fakeModel((req) => (req.mode === "full" ? 'root = Stack([h])\nh = CardHeader("A")' : 'h = CardHeader("B")'));
    const { app } = createApp({ streamer: m.streamer, model: "m", replay: false, link: LINK, log: () => {} });
    await sse(await post(app, "/api/turn", { sessionId: "s", user: { text: "first" } }));
    // The console says the phone holds nothing (it reset): the server must write a full program.
    await sse(await post(app, "/api/turn", { sessionId: "s", program: "", user: { text: "again" } }));
    expect(m.requests[1]!.mode).toBe("full");
    await sse(await post(app, "/api/turn", { sessionId: "s", program: 'root = Stack([h])\nh = CardHeader("Z")', user: { text: "edit" } }));
    expect(m.requests[2]!.mode).toBe("patch");
    expect(m.requests[2]!.messages.at(-1)!.content).toContain('CardHeader("Z")');
  });
});
