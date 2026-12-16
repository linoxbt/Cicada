// The agent server's HTTP routes (SPEC §8). The sender console is the only client: in
// development it reaches these through Vite's /api proxy, so it is same-origin; CORS is open
// only to CICADA_SENDER_ORIGIN when that is set. The receiver never calls the server.

import type { AudioConfig } from "@cicada/transport-audio/config";
import { libraryHash } from "@cicada/library/hash";
import { CallCache, DICT_ID, DICT_SHA256 } from "@cicada/protocol";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { type ChatStreamer, ModelError } from "./model";
import { librarySpec } from "./prompt";
import { isThisMachine, remoteAddress } from "./hub";
import { RateLimiter } from "./limits";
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
   * A public deployment (Vercel): every console that opens the page gets its own household
   * records, so one visitor's Reset or registrations never reach another's, and upstream
   * error text stays in the server log.
   */
  hosted?: boolean;
  /** Requests per minute per client address, by route group; defaults to RATE_LIMITS. */
  rateLimits?: Partial<Record<RouteGroup, number>>;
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
  /** The phones' join key; /api/health shows it only to the laptop itself. */
  key?: string;
}

/** The caller, for rate limits: the proxy's client address when there is one. */
function clientAddress(h: Headers): string {
  // Vercel sets x-real-ip. Locally the dev proxy appends to X-Forwarded-For: its last entry.
  return h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "local";
}

const NO_LOCAL_LINKS: LocalLinks = { wifi: false, addresses: [], bluetooth: null, connected: { wifi: 0, bluetooth: 0 } };

/** The program the phone holds, sent by the console with each turn: the model's context and the mode. */
const MAX_PROGRAM = 20_000;
const MAX_BODY = 64 * 1024;

type RouteGroup = "model" | "tool" | "reset";
/** Per client address per minute. A demo sends a few turns a minute; this only stops floods. */
export const RATE_LIMITS: Readonly<Record<RouteGroup, number>> = { model: 30, tool: 120, reset: 20 };

/** A JSON value small enough for the model prompt: anything larger is refused, not truncated. */
const smallJson = z.unknown().refine((v) => v === undefined || JSON.stringify(v).length <= 4000, "too large");

// forkFrom (A18): a phone's own conversation, started from the room's the first time.
const turnCommon = {
  sessionId: z.string().min(1).max(100),
  forkFrom: z.string().min(1).max(100).optional(),
  program: z.string().max(MAX_PROGRAM).optional(),
};
const turnBody = z.union([
  z.object({ ...turnCommon, user: z.object({ text: z.string().min(1).max(4000) }) }),
  z.object({ ...turnCommon, action: z.object({ message: z.string().max(1000), context: smallJson.optional(), formState: smallJson.optional() }) }),
]);
const fixBody = z.object({ sessionId: z.string().min(1).max(100), statement: z.string().min(1).max(4000), errors: z.array(z.unknown()).max(50), program: z.string().max(MAX_PROGRAM).optional() });
const toolBody = z.object({ name: z.string().min(1).max(100), args: smallJson, callKey: z.string().min(1).max(200), sessionId: z.string().min(1).max(100).optional() });
// demoData: also restart the demo's records (counter back to H-0042, no registrations) and
// forget answered tool calls, so a rehearsed run and the live one show the same ids.
const resetBody = z.object({ sessionId: z.string().min(1).max(100), demoData: z.boolean().optional() });

export function createApp(deps: AppDeps) {
  const app = new Hono();
  const sessions = new Sessions();
  const store = deps.store ?? new DemoStore();
  /** Hosted: one record store per console (by its session id), the oldest forgotten past 200. */
  const stores = new Map<string, DemoStore>();
  const storeFor = (sessionId: string | undefined): DemoStore => {
    if (!deps.hosted || !sessionId) return store;
    let s = stores.get(sessionId);
    if (s) stores.delete(sessionId);
    else s = new DemoStore();
    stores.set(sessionId, s);
    while (stores.size > 200) stores.delete(stores.keys().next().value!);
    return s;
  };
  const calls = new CallCache<ToolCallResult>();
  const log = deps.log ?? ((line: string) => console.log(line));
  const libHash = libraryHash(librarySpec.schema);
  const limits = { ...RATE_LIMITS, ...deps.rateLimits };
  const limiter = new RateLimiter();

  if (deps.senderOrigin) app.use("/api/*", cors({ origin: deps.senderOrigin, allowMethods: ["GET", "POST"] }));
  app.use("/api/*", bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: { code: "too_large", message: `request body over ${MAX_BODY} bytes` } }, 413) }));
  app.use("/api/*", async (c, next) => {
    if (c.req.method !== "POST") return next();
    // JSON only: a page on another site cannot send that without a CORS preflight we refuse.
    if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("application/json")) {
      return c.json({ error: { code: "unsupported_media_type", message: "send application/json" } }, 415);
    }
    const path = c.req.path;
    const group: RouteGroup = path === "/api/tool" ? "tool" : path === "/api/reset" ? "reset" : "model";
    const who = clientAddress(c.req.raw.headers);
    if (!limiter.allow(`${group}:${who}`, limits[group])) {
      return c.json({ error: { code: "rate_limited", message: "too many requests; wait a minute" } }, 429, { "retry-after": "60" });
    }
    return next();
  });

  /** The local links; the join key only for a console running on the laptop itself. */
  const localFor = (headers: Headers, socketAddress: string | undefined): LocalLinks => {
    const l = deps.local?.() ?? NO_LOCAL_LINKS;
    if (l.key === undefined || isThisMachine(remoteAddress(headers, socketAddress))) return l;
    const { key: _hidden, ...rest } = l;
    return rest;
  };

  /** What a client is told about a failed model call; the details go to the server log. */
  const publicError = (err: unknown): { code: string; message: string } => {
    const code = err instanceof ModelError ? err.code : "model_error";
    const detail = err instanceof Error ? err.message : String(err);
    if (!deps.hosted) return { code, message: detail };
    if (err instanceof ModelError && err.status) return { code, message: `the model service answered HTTP ${err.status}` };
    if (err instanceof ModelError && err.code === "model_timeout") return { code, message: detail };
    return { code, message: code === "model_unavailable" ? "the model service could not be reached" : "the model call failed" };
  };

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
      local: localFor(c.req.raw.headers, (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress),
    });
  });

  app.post("/api/turn", async (c) => {
    const input = await body(c.req.raw, turnBody);
    if (input instanceof Response) return input;
    if (!deps.streamer) return c.json({ error: { code: "model_unavailable", message: "no model configured: set NEBIUS_API_KEY and NEBIUS_MODEL, or DEMO_REPLAY=1" } }, 503);
    const session = input.forkFrom ? sessions.fork(input.sessionId, input.forkFrom) : sessions.get(input.sessionId);
    if (session.busy) return c.json({ error: { code: "busy", message: "a turn is already running for this session" } }, 409);
    // The console's copy of what the phone holds wins: it saw every fix and drop, and it picks
    // full or patch mode from it, so the two sides always agree on the mode.
    if (input.program !== undefined) session.program = input.program;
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
        const pub = publicError(err);
        log(`turn failed: ${pub.code} ${err instanceof Error ? err.message : String(err)}`);
        await stream.writeSSE({ event: "error", data: JSON.stringify(pub) });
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
        program: input.program ?? sessions.get(input.sessionId).program,
        signal: c.req.raw.signal,
      });
      return c.json({ statements });
    } catch (err) {
      log(`fix failed: ${err instanceof Error ? err.message : String(err)}`);
      return c.json({ error: publicError(err) }, 502);
    }
  });

  app.post("/api/tool", async (c) => {
    const input = await body(c.req.raw, toolBody);
    if (input instanceof Response) return input;
    // A repeated RPC_CALL (same session, msgId and call id) returns the stored result (SPEC §13).
    const target = storeFor(input.sessionId);
    const key = deps.hosted && input.sessionId ? `${input.sessionId}|${input.callKey}` : input.callKey;
    const r = await calls.run(key, async () => runTool(input.name, input.args, target));
    return c.json(r.ok ? { ok: true, data: r.result } : { ok: false, error: r.error });
  });

  app.post("/api/reset", async (c) => {
    const input = await body(c.req.raw, resetBody);
    if (input instanceof Response) return input;
    sessions.reset(input.sessionId);
    if (input.demoData) {
      // Hosted: only this console's records. Its old call keys go with them (they start with its id).
      if (deps.hosted) stores.delete(input.sessionId);
      else {
        store.reset();
        calls.clear();
      }
    }
    return c.json({ ok: true });
  });

  return { app, sessions, store };
}
