// The agent server as one Vercel Node function (scripts/vercel-build.mjs bundles this file).
// Every /api/* request is routed here; Hono sees the original path.
//
// State (sessions, the household store, the tool-call cache) lives in memory, as on the laptop.
// A warm instance keeps it between turns; a cold start begins a fresh session, the same as
// pressing Reset on the console.

import { getRequestListener } from "@hono/node-server";
import { boot } from "./boot";

// The build copies corpus/replay next to the bundle.
const { app } = boot(process.env, { replayDir: new URL("./replay/", import.meta.url), replayWhenNoModel: true, hosted: true });

export default getRequestListener(app.fetch);
