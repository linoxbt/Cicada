// Worker thread for run.ts: simulates one sweep setting per message. Each worker has its
// own ggwave module, so the 4-instance limit applies per worker (each job uses two).

import { parentPort } from "node:worker_threads";
import { loadGgwave } from "@cicada/transport-audio/modem";
import { simulateSetting, type SimJob } from "./sim";

const gg = await loadGgwave();
parentPort?.on("message", (msg: { id: number; job: SimJob }) => {
  try {
    parentPort?.postMessage({ id: msg.id, result: simulateSetting(gg, msg.job) });
  } catch (err) {
    parentPort?.postMessage({ id: msg.id, error: (err as Error).stack ?? String(err) });
  }
});
parentPort?.postMessage({ ready: true });
