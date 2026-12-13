// Starts the agent server: `pnpm server` (reads .env). DEMO_REPLAY=1 serves recorded programs
// instead of calling the model (see boot.ts).

import { serve } from "@hono/node-server";
import { boot } from "./boot";

const { app, model, replay } = boot(process.env);
const port = Number(process.env.PORT) || 8787;
serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, (info) => {
  console.log(`Cicada server on http://127.0.0.1:${info.port} (${replay ? "replay" : model || "no model"})`);
});
