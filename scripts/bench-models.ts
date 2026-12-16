// Model benchmark (SPEC §5 "Model", §16 M2). Sends the 10 prompts to Nebius models with exactly
// the server's first-turn request (system prompt with tools, temperature 0.2, max 900 tokens),
// cleans and validates each answer the way the server will, and ranks the models.
//
//   pnpm bench:models --list                              # model ids on the account
//   pnpm bench:models --models a,b,c --runs 3             # screening
//   pnpm bench:models --models a --runs 10                # M2 acceptance for the winner
//
// Options: --prompts 1,4,7 (default all 10), --concurrency 2, --out docs/bench.
// Needs NEBIUS_API_KEY in the environment or in .env (never committed, never printed).
// Writes every answer to docs/bench/models-<time>.jsonl and the tables to a .md beside it.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { complete, createNebiusClient, MAX_TOKENS, nebiusStreamer, ModelError } from "@cicada/server/model";
import { cleanProgram, systemPrompt } from "@cicada/server/prompt";
import { checkProgram } from "@cicada/server/validate";
import { BENCH_PROMPTS } from "./bench-models/prompts";
import { renderMarkdown, scoreModel, type BenchRecord } from "./bench-models/score";

const { values } = parseArgs({
  options: {
    list: { type: "boolean", default: false },
    models: { type: "string" },
    runs: { type: "string", default: "3" },
    prompts: { type: "string" },
    concurrency: { type: "string", default: "2" },
    out: { type: "string", default: "docs/bench" },
  },
});

function positiveInt(name: string, raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a positive integer, got "${raw}"`);
  return n;
}

const client = createNebiusClient();

if (values.list) {
  const ids: string[] = [];
  for await (const m of client.models.list()) ids.push(m.id);
  console.log(ids.sort().join("\n"));
  process.exit(0);
}

const models = (values.models ?? "").split(",").map((m) => m.trim()).filter(Boolean);
if (models.length === 0) throw new Error("pass --models a,b,c (see --list for ids)");
const runs = positiveInt("runs", values.runs);
const concurrency = positiveInt("concurrency", values.concurrency);
const promptIds = values.prompts
  ? values.prompts.split(",").map((p) => positiveInt("prompts", p.trim()))
  : BENCH_PROMPTS.map((_, i) => i + 1);
for (const id of promptIds) if (id > BENCH_PROMPTS.length) throw new Error(`--prompts: there is no prompt ${id}`);

const streamer = nebiusStreamer(client);
const system = systemPrompt(false);
const jobs = models.flatMap((model) => promptIds.flatMap((promptId) => Array.from({ length: runs }, (_, i) => ({ model, promptId, run: i + 1 }))));
const records: BenchRecord[] = [];

async function runJob(job: (typeof jobs)[number]): Promise<BenchRecord> {
  const prompt = BENCH_PROMPTS[job.promptId - 1] as string;
  try {
    const r = await complete(streamer, { model: job.model, system, messages: [{ role: "user", content: prompt }], maxTokens: MAX_TOKENS.full });
    const program = cleanProgram(r.text);
    const report = checkProgram(program);
    return {
      ...job, callOk: true, raw: r.text, program, clean: report.clean,
      errorCodes: report.errors.map((e) => e.code), unknownTools: report.unknownTools, unresolved: report.unresolved,
      statementCount: report.screenStatementCount, chars: program.length, tokensIn: r.tokensIn, tokensOut: r.tokensOut, ms: r.ms, firstTokenMs: r.firstTokenMs,
    };
  } catch (err) {
    const callError = err instanceof ModelError ? `${err.code}: ${err.message}` : String(err);
    return {
      ...job, callOk: false, callError, raw: "", program: "", clean: false, errorCodes: [], unknownTools: [], unresolved: [],
      statementCount: 0, chars: 0, tokensIn: null, tokensOut: null, ms: 0, firstTokenMs: null,
    };
  }
}

console.log(`${jobs.length} calls: ${models.length} model(s) × ${promptIds.length} prompt(s) × ${runs} run(s), ${concurrency} at a time`);
let next = 0;
await Promise.all(
  Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
    while (next < jobs.length) {
      const job = jobs[next++] as (typeof jobs)[number];
      const r = await runJob(job);
      records.push(r);
      const status = !r.callOk ? `FAILED ${r.callError}` : r.clean ? "clean" : `unclean ${[...r.errorCodes, ...r.unknownTools.map((t) => `tool:${t}`)].join(",") || "(no root)"}`;
      console.log(`[${records.length}/${jobs.length}] ${r.model} p${r.promptId} #${r.run} ${status} · ${r.tokensOut ?? "?"} tok · ${(r.ms / 1000).toFixed(1)} s`);
    }
  }),
);

records.sort((a, b) => a.model.localeCompare(b.model) || a.promptId - b.promptId || a.run - b.run);
const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
mkdirSync(values.out, { recursive: true });
const base = join(values.out, `models-${stamp}`);
writeFileSync(`${base}.jsonl`, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
const md = renderMarkdown(models.map((m) => scoreModel(m, records)), { date: stamp, runsPerPrompt: runs, prompts: promptIds.length });
writeFileSync(`${base}.md`, `${md}\n`);
console.log(`\n${md}\n\nWrote ${base}.jsonl and ${base}.md`);
