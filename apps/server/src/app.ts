// The agent server's HTTP routes (SPEC §8). The sender console is the only client: in
// development it reaches these through Vite's /api proxy, so it is same-origin; CORS is open
// only to CICADA_SENDER_ORIGIN when that is set. The receiver never calls the server.

import type { AudioConfig } from "@cicada/transport-audio/config";
import { libraryHash } from "@cicada/library/hash";
import { CallCache, DICT_ID, DICT_SHA256 } from "@cicada/protocol";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { type ChatStreamer, ModelError } from "./model";
import { librarySpec } from "./prompt";
import { Sessions } from "./sessions";
import { DemoStore } from "./store";
import { runTool, type ToolCallResult } from "./tools";
import { runFix, runTurn, type TurnInput, userTurnText } from "./turn";

/** The audio settings both apps use (A12), from .env; the phone gets the same values at build time. */
export type LinkConfig = AudioConfig;

export interface AppDeps {
  /** The model backend: Nebius, or the replay streamer. Null when neither is configured. */
  streamer: ChatStreamer | null;
  model: string;
  /** Recorded programs for turns the live model fails before writing anything (REPLAY_FALLBACK). */
  fallback?: ChatStreamer;
  replay: boolean;
  link: LinkConfig;
  senderOrigin?: string;
  store?: DemoStore;
  log?: (line: string) => void;
  /**
   * A18: the links this server offers besides sound, reported by /api/health. Only the local
   * server has them (a Vercel function cannot hold sockets or a radio).
   */
  local?: () => LocalLinks;
}

export interface LocalLinks {
  /** The Wi-Fi hub at /api/link is running. */
  wifi: boolean;
  /** The laptop's LAN addresses, for the phone's link. */
  addresses: string[];
  /** Bluetooth: "on", "off" (adapter off), "unavailable" (no adapter or no driver), or null when not enabled. */
  bluetooth: "on" | "off" | "unavailable" | null;
  /** Phones connected right now, per link. */
  connected: { wifi: number; bluetooth: number };
}

const NO_LOCAL_LINKS: LocalLinks = { wifi: false, addresses: [], bluetooth: null, connected: { wifi: 0, bluetooth: 0 } };

// forkFrom (A18): a phone's own conversation, started from the room's the first time.
const turnBody = z.union([
  z.object({ sessionId: z.string().min(1).max(100), forkFrom: z.string().min(1).max(100).optional(), user: z.object({ text: z.string().min(1).max(4000) }) }),
  z.object({
    sessionId: z.string().min(1).max(100),
    forkFrom: z.string().min(1).max(100).optional(),
    action: z.object({ message: z.string().max(1000), context: z.unknown().optional(), formState: z.unknown().optional() }),
  }),
]);
const fixBody = z.object({ sessionId: z.string().min(1).max(100), statement: z.string().min(1).max(4000), errors: z.array(z.unknown()).max(50) });
const toolBody = z.object({ name: z.string().min(1).max(100), args: z.unknown(), callKey: z.string().min(1).max(200) });
// demoData: also restart the demo's records (counter back to H-0042, no registrations) and
// forget answered tool calls, so a rehearsed run and the live one show the same ids.
const resetBody = z.object({ sessionId: z.string().min(1).max(100), demoData: z.boolean().optional() });

export function createApp(deps: AppDeps) {
  const app = new Hono();
  const sessions = new Sessions();
  const store = deps.store ?? new DemoStore();
  const calls = new CallCache<ToolCallResult>();
  const log = deps.log ?? ((line: string) => console.log(line));
  const libHash = libraryHash(librarySpec.schema);

  if (deps.senderOrigin) app.use("/api/*", cors({ origin: deps.senderOrigin, allowMethods: ["GET", "POST"] }));

  const badRequest = (message: string) => Response.json({ error: { code: "bad_request", message } }, { status: 400 });
  const body = async <T>(req: Request, schema: z.ZodType<T>): Promise<T | Response> => {
    let json: unknown;
    try {
      json = await req.json();
    } catch {
      return badRequest("body is not JSON");
    }
    const r = schema.safeParse(json);
    return r.success ? r.data : badRequest(r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  };

  app.get("/api/health", async (c) => {
    const lib = await libHash;
    return c.json({
      ok: deps.streamer !== null,
      model: deps.replay ? "replay" : deps.model,
      replay: deps.replay,
      libraryHash: lib.sha256,
      libraryVersion: lib.version,
      dictId: DICT_ID,
      dictHash: DICT_SHA256,
      link: deps.link,
      local: deps.local?.() ?? NO_LOCAL_LINKS,
    });
  });

  app.post("/api/turn", async (c) => {
    const input = await body(c.req.raw, turnBody);
    if (input instanceof Response) return input;
    if (!deps.streamer) return c.json({ error: { code: "model_unavailable", message: "no model configured: set NEBIUS_API_KEY and NEBIUS_MODEL, or DEMO_REPLAY=1" } }, 503);
    const session = input.forkFrom ? sessions.fork(input.sessionId, input.forkFrom) : sessions.get(input.sessionId);
    if (session.busy) return c.json({ error: { code: "busy", message: "a turn is already running for this session" } }, 409);
    session.busy = true;
    const turn: TurnInput = "user" in input ? { user: input.user } : { action: input.action };
    const ac = new AbortController();
    return streamSSE(c, async (stream) => {
      stream.onAbort(() => ac.abort(new Error("client disconnected")));
      try {
        const done = await runTurn(session, turn, {
          streamer: deps.streamer!,
          model: deps.model,
          signal: ac.signal,
          ...(deps.fallback ? { fallback: deps.fallback } : {}),
          onDelta: (text) => void stream.writeSSE({ event: "delta", data: JSON.stringify({ text }) }),
        });
        sessions.propagate(input.sessionId, userTurnText(turn), done.program, done.mode);
        log(`turn ${done.mode} ${done.ms} ms tokens ${done.tokensIn ?? "?"} in / ${done.tokensOut ?? "?"} out${done.replayed ? ` (replayed: model ${done.replayed.reason})` : ""}`);
        await stream.writeSSE({ event: "done", data: JSON.stringify(done) });
      } catch (err) {
        if (ac.signal.aborted) return;
        const code = err instanceof ModelError ? err.code : "model_error";
        const message = err instanceof Error ? err.message : String(err);
        log(`turn failed: ${code} ${message}`);
        await stream.writeSSE({ event: "error", data: JSON.stringify({ code, message }) });
      } finally {
        session.busy = false;
      }
    });
  });

  app.post("/api/fix", async (c) => {
    const input = await body(c.req.raw, fixBody);
    if (input instanceof Response) return input;
    // Replay programs are recorded clean; there is no model to ask, so the statement is dropped.
    if (!deps.streamer || deps.replay) return c.json({ statements: "" });
    try {
      const statements = await runFix(input.statement, input.errors, {
        streamer: deps.streamer,
        model: deps.model,
        program: sessions.get(input.sessionId).program,
      });
      return c.json({ statements });
    } catch (err) {
      const code = err instanceof ModelError ? err.code : "model_error";
      return c.json({ error: { code, message: err instanceof Error ? err.message : String(err) } }, 502);
    }
  });

  app.post("/api/tool", async (c) => {
    const input = await body(c.req.raw, toolBody);
    if (input instanceof Response) return input;
    // A repeated RPC_CALL (same session, msgId and call id) returns the stored result (SPEC §13).
    const r = await calls.run(input.callKey, async () => runTool(input.name, input.args, store));
    return c.json(r.ok ? { ok: true, data: r.result } : { ok: false, error: r.error });
  });

  app.post("/api/reset", async (c) => {
    const input = await body(c.req.raw, resetBody);
    if (input instanceof Response) return input;
    sessions.reset(input.sessionId);
    if (input.demoData) {
      store.reset();
      calls.clear();
    }
    return c.json({ ok: true });
  });

  return { app, sessions, store };
}
