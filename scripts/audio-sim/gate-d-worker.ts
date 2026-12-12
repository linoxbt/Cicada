// Worker thread for gate-d-run.ts: one Gate D trial per message.

import { parentPort } from "node:worker_threads";
import { loadGgwave } from "@cicada/transport-audio/modem";
import { type DemoOptions, runDemo } from "./gate-d";

const gg = await loadGgwave();
parentPort?.on("message", (msg: { id: number; job: DemoOptions }) => {
  runDemo(gg, msg.job).then(
    (result) => parentPort?.postMessage({ id: msg.id, result }),
    (err: unknown) => parentPort?.postMessage({ id: msg.id, error: (err as Error).stack ?? String(err) }),
  );
});
parentPort?.postMessage({ ready: true });
