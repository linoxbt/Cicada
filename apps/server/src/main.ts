// Starts the agent server: `pnpm server` (reads .env). DEMO_REPLAY=1 serves recorded programs
// instead of calling the model, for rehearsals, tests and as the venue fallback (SPEC §8).

import { serve } from "@hono/node-server";
import { createApp, type LinkConfig } from "./app";
import { createNebiusClient, nebiusStreamer, type ChatStreamer } from "./model";
import { Replay } from "./replay";

const env = process.env;
const replay = env.DEMO_REPLAY === "1";
let streamer: ChatStreamer | null = null;
let model = env.NEBIUS_MODEL?.trim() ?? "";
if (replay) {
  streamer = new Replay({ chunkMs: Number(env.REPLAY_CHUNK_MS ?? 25) }).streamer();
  model = "replay";
} else if (env.NEBIUS_API_KEY && model) {
  streamer = nebiusStreamer(createNebiusClient(env));
} else {
  console.warn("No model configured: set NEBIUS_API_KEY and NEBIUS_MODEL in .env, or run with DEMO_REPLAY=1. /api/turn answers 503.");
}

const link: LinkConfig = {
  protocol: env.CICADA_PROTOCOL?.trim() || "AUDIBLE_FAST",
  dss: (env.CICADA_DSS?.trim() || "on") !== "off",
  volume: Number(env.CICADA_VOLUME) || 25,
  frameMax: Math.min(140, Number(env.CICADA_FRAME_MAX) || 120),
};

const { app } = createApp({ streamer, model, replay, link, ...(env.CICADA_SENDER_ORIGIN ? { senderOrigin: env.CICADA_SENDER_ORIGIN } : {}) });
const port = Number(env.PORT) || 8787;
serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, (info) => {
  console.log(`Cicada server on http://127.0.0.1:${info.port} (${replay ? "replay" : model || "no model"})`);
});
