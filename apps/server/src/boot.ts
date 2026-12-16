// Builds the agent server from the environment. Shared by the local server (main.ts) and the
// Vercel function (vercel.ts), so both run the same model, fallback and link settings.
//
// DEMO_REPLAY=1 serves recorded programs instead of calling the model, for rehearsals, tests and
// as the venue fallback (SPEC §8).

import { audioConfigFrom } from "@cicada/transport-audio/config";
import { type AppDeps, createApp, type LinkConfig } from "./app";
import { createNebiusClient, nebiusStreamer, type ChatStreamer } from "./model";
import { Replay } from "./replay";

export interface BootOptions {
  /** Where the recorded programs live; defaults to corpus/replay in the repo. */
  replayDir?: URL;
  /**
   * With no model configured, answer turns from the recordings instead of 503. The hosted
   * deployment uses this so the page works before NEBIUS_API_KEY is set; the console labels
   * every such turn as replay.
   */
  replayWhenNoModel?: boolean;
  /** A public deployment: per-console records and no upstream error text (see AppDeps.hosted). */
  hosted?: boolean;
  /** A18: the Wi-Fi hub and Bluetooth state, when this process runs them (main.ts). */
  local?: AppDeps["local"];
}

export interface Booted {
  app: ReturnType<typeof createApp>["app"];
  /** "replay", the model id, or "" when no model is configured. */
  model: string;
  replay: boolean;
}

export function boot(env: NodeJS.ProcessEnv, opts: BootOptions = {}): Booted {
  const chunkMs = Number(env.REPLAY_CHUNK_MS ?? 25);
  const recordings = () => new Replay({ chunkMs, ...(opts.replayDir ? { dir: opts.replayDir } : {}) }).streamer();
  let replay = env.DEMO_REPLAY === "1";
  let streamer: ChatStreamer | null = null;
  let model = env.NEBIUS_MODEL?.trim() ?? "";
  let fallback: ChatStreamer | undefined;
  if (!replay && env.NEBIUS_API_KEY && model) {
    streamer = nebiusStreamer(createNebiusClient(env));
    // Venue fallback (SPEC §19): a turn the model can't start is answered from corpus/replay and
    // labelled "replayed" on the console. REPLAY_FALLBACK=0 turns it off.
    if (env.REPLAY_FALLBACK !== "0") fallback = recordings();
  } else if (!replay && opts.replayWhenNoModel) {
    console.warn("No model configured (NEBIUS_API_KEY and NEBIUS_MODEL): answering turns from the recordings.");
    replay = true;
  } else if (!replay) {
    console.warn("No model configured: set NEBIUS_API_KEY and NEBIUS_MODEL in .env, or run with DEMO_REPLAY=1. /api/turn answers 503.");
  }
  if (replay) {
    streamer = recordings();
    model = "replay";
  }

  // Invalid CICADA_* values stop the server: the phone would run other settings and hear nothing.
  const link: LinkConfig = audioConfigFrom(env);
  const { app } = createApp({ streamer, model, replay, link, ...(fallback ? { fallback } : {}), ...(env.CICADA_SENDER_ORIGIN ? { senderOrigin: env.CICADA_SENDER_ORIGIN } : {}), ...(opts.local ? { local: opts.local } : {}), ...(opts.hosted ? { hosted: true } : {}) });
  return { app, model, replay };
}
