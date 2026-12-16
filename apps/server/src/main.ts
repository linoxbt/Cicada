// Starts the agent server: `pnpm server` (reads .env). DEMO_REPLAY=1 serves recorded programs
// instead of calling the model (see boot.ts).
//
// A18: the same process runs the Wi-Fi hub at /api/link (phones reach it through the console's
// dev server, which proxies /api with WebSockets), and, with CICADA_BLE=1, the Bluetooth
// peripheral, which joins the hub as phones do.

import { serve } from "@hono/node-server";
import { type Bluetooth, startBluetooth } from "./ble";
import { boot } from "./boot";
import { type Hub, attachHub, lanAddresses } from "./hub";

let hub: Hub | null = null;
let ble: Bluetooth | null = null;

const { app, model, replay } = boot(process.env, {
  local: () => ({
    wifi: hub !== null,
    addresses: lanAddresses(),
    bluetooth: ble ? ble.state() : null,
    connected: { wifi: hub?.stats().phones ?? 0, bluetooth: ble?.connected() ?? 0 },
    ...(hub ? { key: hub.key } : {}),
  }),
});
const port = Number(process.env.PORT) || 8787;
const server = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, (info) => {
  console.log(`Cicada server on http://127.0.0.1:${info.port} (${replay ? "replay" : model || "no model"})`);
  const lan = lanAddresses();
  console.log(`Nearby link (Wi-Fi) on /api/link. Phones on this network open https://${lan[0] ?? "<laptop-ip>"}:${process.env.SENDER_PORT || 5173}/phone/?transport=wifi`);
});
hub = attachHub(server, { log: (l) => console.log(l) });
if (process.env.CICADA_BLE === "1") ble = await startBluetooth({ hub, name: process.env.CICADA_BLE_NAME || "Cicada", log: (l) => console.log(l) });

// Ctrl-C or a stop signal: close the hub's sockets and the HTTP server, then exit.
let closing = false;
const shutdown = (signal: string) => {
  if (closing) return;
  closing = true;
  console.log(`${signal}: shutting down`);
  hub?.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
