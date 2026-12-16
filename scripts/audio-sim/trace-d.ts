// npx tsx scripts/audio-sim/trace-d.ts <seed> [scenario]: one Gate D trial with every frame and link
// event logged (stdout), and its result (stderr). For debugging a trial that pnpm gate:d reports stopped.
import { loadGgwave } from "@cicada/transport-audio/modem";
import { runDemo } from "./gate-d";
import { SCENARIOS } from "./scenarios";
const seed = Number(process.argv[2]);
const scenario = SCENARIOS.find((s) => s.id === (process.argv[3] ?? "1m-quiet"))!;
const gg = await loadGgwave();
const lines: string[] = [];
const r = await runDemo(gg, { scenario, seed, stepLimitS: 180, trace: (l) => lines.push(l) });
process.stdout.write(lines.join("\n") + "\n");
process.stderr.write(JSON.stringify({ complete: r.complete, failedAt: r.failedAt, steps: r.steps }) + "\n");
