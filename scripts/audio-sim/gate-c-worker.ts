// Worker thread for gate-c-run.ts: one Gate C trial per message.

import { parentPort } from "node:worker_threads";
import { loadGgwave } from "@cicada/transport-audio/modem";
import { runTrial, type TrialOptions } from "./gate-c";

const gg = await loadGgwave();
parentPort?.on("message", (msg: { id: number; job: TrialOptions }) => {
  runTrial(gg, msg.job).then(
    (result) => parentPort?.postMessage({ id: msg.id, result }),
    (err: unknown) => parentPort?.postMessage({ id: msg.id, error: (err as Error).stack ?? String(err) }),
  );
});
parentPort?.postMessage({ ready: true });
