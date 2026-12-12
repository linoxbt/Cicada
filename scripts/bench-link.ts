// pnpm bench:link [--runs 200]: the M7 numbers at scale. Runs the demo sequence (first
// screen, clinics patch, children patch) over the simulated channel at 0/10/30/50% loss with
// 20% reordering and 10% duplication, and prints a Markdown table for docs/BENCHMARKS.md.
// Air time follows AUDIBLE_FAST (0.94 s + 60 ms per byte), FRAME_MAX 120.

import { readFileSync } from "node:fs";
import { demoSequence, fullyRecovered, runTrial, type TrialResult } from "@cicada/link/trial";

const runs = Number(process.argv[process.argv.indexOf("--runs") + 1]) || 200;
const corpus = (name: string) => readFileSync(new URL(`../corpus/programs/${name}.oui`, import.meta.url), "utf8");
const SEQUENCE = demoSequence(corpus("spec-first-screen"), [corpus("spec-clinics-patch"), corpus("spec-children-patch")]);
const LABELS = ["first screen", "clinics patch", "children patch"];

function pct(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? NaN;
}
const sec = (ms: number) => (ms / 1000).toFixed(1);

const rows: string[] = [];
const roundRows: string[] = [];
for (const loss of [0, 0.1, 0.3, 0.5]) {
  const results: TrialResult[] = [];
  for (let seed = 1; seed <= runs; seed++) results.push(await runTrial(seed, loss, SEQUENCE));
  const errors = results.flatMap((r) => r.errors);
  const twice = results.filter((r) => r.maxRenders > 1).length;
  const recovered = results.filter(fullyRecovered).length;
  const perMsg = LABELS.map((_, i) => results.map((r) => r.messages[i]!));
  const times = perMsg.map((ms) => ms.filter((m) => m.missing?.length === 0).map((m) => m.ms));
  rows.push(
    `| ${loss * 100}% | ${((recovered / runs) * 100).toFixed(1)}% (${recovered}/${runs}) | ` +
      times.map((t) => `${sec(pct(t, 50))} / ${sec(pct(t, 95))}`).join(" | ") +
      ` | ${twice} | ${errors.length} |`,
  );
  const rounds = results.flatMap((r) => r.messages.map((m) => m.rounds));
  const hist = [0, 1, 2, 3].map((n) => rounds.filter((x) => x === n).length);
  const gaps = results.flatMap((r) => r.messages).filter((m) => m.missing === null || m.missing.length > 0).length;
  roundRows.push(`| ${loss * 100}% | ${hist.join(" | ")} | ${gaps} |`);
  if (errors.length) console.error(errors.slice(0, 5));
}

console.log(`Runs per loss rate: ${runs}. Seeds 1-${runs}. Times are median / 95th percentile, from send to the receiver's completion, in simulated seconds.\n`);
console.log(`| Loss | Fully recovered | ${LABELS.join(" | ")} | Rendered twice | Errors |`);
console.log(`|---|---|---|---|---|---|---|`);
for (const r of rows) console.log(r);
console.log(`\nAnswered NACK rounds per message (${runs * LABELS.length} messages per loss rate):\n`);
console.log(`| Loss | 0 rounds | 1 | 2 | 3 | Completed with gaps |`);
console.log(`|---|---|---|---|---|---|`);
for (const r of roundRows) console.log(r);
