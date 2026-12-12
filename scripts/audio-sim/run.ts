// pnpm spike:sim [--frames 20] [--quick] [--no-write]
//
// Runs the over-the-air procedure of docs/BENCHMARKS.md §3 through the simulated channel:
// every scenario the procedure asks for, both DSS modes, all six protocols, 20/60/120 B.
// Writes the same summary and sent CSVs the spike page writes, into docs/bench-sim/, then
// runs the Gate A report on them, plus a signal-level sweep that shows each setting's margin.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { PROTOCOLS, planSweep, sentCsv, summaryCsv, type PlannedSetting, type SentFrame, type SettingSummary } from "../audio-spike/core";
import { decide, pool, renderReport, spliceReport } from "../audio-spike/report";
import { loadDir } from "../audio-spike/report-files";
import { DRY_ROOM, LIVE_ROOM, LIVING_ROOM, NOISE_SPL, TYPICAL_DEVICES, WEAK_DEVICES, type Scenario } from "./channel";
import type { SettingResult, SimJob } from "./sim";

const args = process.argv.slice(2);
const quick = args.includes("--quick");
const write = !args.includes("--no-write");
const framesArg = args.indexOf("--frames");
const FRAMES = framesArg >= 0 ? Number(args[framesArg + 1]) : quick ? 6 : 20;
const SIZES = [20, 60, 120] as const;
const LEVELS = quick ? [30, 39, 48] : [24, 27, 30, 33, 36, 39, 42, 45, 48, 51, 54];

const root = resolve(import.meta.dirname, "../..");
const outDir = join(root, "docs/bench-sim");
const docPath = join(root, "docs/BENCHMARKS.md");

/** The runs the over-the-air procedure asks for (§3 steps 8–9), with labels as the page writes them. */
const SCENARIOS: Scenario[] = [
  { id: "1m-quiet", distance: "1m", room: "quiet", distanceM: 1, noise: "quiet", devices: TYPICAL_DEVICES, captureRate: 48_000 },
  { id: "0.5m-quiet", distance: "0.5m", room: "quiet", distanceM: 0.5, noise: "quiet", devices: TYPICAL_DEVICES, captureRate: 48_000 },
  { id: "2m-quiet", distance: "2m", room: "quiet", distanceM: 2, noise: "quiet", devices: TYPICAL_DEVICES, captureRate: 48_000 },
  { id: "1m-talk", distance: "1m", room: "talk", distanceM: 1, noise: "talk", devices: TYPICAL_DEVICES, captureRate: 48_000 },
  { id: "1m-weak", distance: "1m", room: "weak devices", distanceM: 1, noise: "quiet", devices: WEAK_DEVICES, captureRate: 48_000 },
  { id: "1m-44k", distance: "1m", room: "44.1 kHz phone", distanceM: 1, noise: "quiet", devices: TYPICAL_DEVICES, captureRate: 44_100 },
  { id: "1m-dry", distance: "1m", room: "dry room", distanceM: 1, noise: "quiet", devices: TYPICAL_DEVICES, captureRate: 48_000, acoustics: DRY_ROOM },
  { id: "1m-live", distance: "1m", room: "live room", distanceM: 1, noise: "quiet", devices: TYPICAL_DEVICES, captureRate: 48_000, acoustics: LIVE_ROOM },
];

// ---------------------------------------------------------------------------
// Worker pool

interface Pending {
  job: SimJob;
  resolve: (r: SettingResult) => void;
  reject: (e: Error) => void;
}

function makePool(size: number) {
  const queue: Pending[] = [];
  const workers: Worker[] = [];
  let nextId = 0;
  const inFlight = new Map<number, Pending>();
  const idle: Worker[] = [];
  const pump = () => {
    while (idle.length && queue.length) {
      const w = idle.pop() as Worker;
      const p = queue.shift() as Pending;
      const id = nextId++;
      inFlight.set(id, p);
      w.postMessage({ id, job: p.job });
    }
  };
  for (let i = 0; i < size; i++) {
    const w = new Worker(new URL("./worker.ts", import.meta.url), { execArgv: ["--import", "tsx"] });
    w.on("message", (m: { ready?: true; id?: number; result?: SettingResult; error?: string }) => {
      if (m.id !== undefined) {
        const p = inFlight.get(m.id);
        inFlight.delete(m.id);
        if (m.error) p?.reject(new Error(m.error));
        else if (m.result) p?.resolve(m.result);
      }
      idle.push(w);
      pump();
    });
    w.on("error", (e: unknown) => {
      const err = e instanceof Error ? e : new Error(String(e));
      for (const p of inFlight.values()) p.reject(err);
    });
    workers.push(w);
  }
  return {
    run: (job: SimJob) => new Promise<SettingResult>((resolve, reject) => {
      queue.push({ job, resolve, reject });
      pump();
    }),
    close: () => Promise.all(workers.map((w) => w.terminate())),
  };
}

// ---------------------------------------------------------------------------

const seedOf = (...parts: (string | number)[]) => {
  let h = 2166136261;
  for (const ch of parts.join("|")) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
};

function plan(runId: number, dss: boolean): PlannedSetting[] {
  return planSweep({ runId, protocols: PROTOCOLS, dss, frameSizes: SIZES, volume: 25, framesPerSetting: FRAMES, gapMs: 150, includeBinary: false });
}

const started = Date.now();
const elapsed = () => `${((Date.now() - started) / 1000).toFixed(0)} s`;
const workerCount = Math.max(1, availableParallelism());
const sim = makePool(workerCount);
console.log(`spike:sim · ${FRAMES} frames per setting · ${workerCount} workers${quick ? " · quick" : ""}`);

// 1. The procedure's runs.
interface RunOut {
  scenario: Scenario;
  runId: number;
  dss: boolean;
  settings: PlannedSetting[];
  results: SettingResult[];
}
const runs: RunOut[] = [];
let runId = 100;
const scenarioJobs: Promise<void>[] = [];
for (const scenario of SCENARIOS) {
  for (const dss of [false, true]) {
    const id = runId++;
    const settings = plan(id, dss);
    const out: RunOut = { scenario, runId: id, dss, settings, results: [] };
    runs.push(out);
    scenarioJobs.push(
      Promise.all(settings.map((setting) => sim.run({ scenario, runId: id, setting, seed: seedOf(scenario.id, id, setting.settingId) }))).then((r) => {
        out.results = r;
        const ok = r.filter((x) => x.exact / x.expected >= 0.95).length;
        console.log(`  ${scenario.id.padEnd(11)} DSS ${dss ? "on " : "off"}: ${ok}/${r.length} settings at ≥95% · ${elapsed()}`);
      }),
    );
  }
}

// 2. Signal-level sweep at 1 m, quiet, typical devices.
interface LevelOut {
  level: number;
  setting: PlannedSetting;
  result?: SettingResult;
}
const levelRuns: LevelOut[] = [];
const levelJobs: Promise<void>[] = [];
const base = SCENARIOS[0] as Scenario;
for (const level of LEVELS) {
  for (const dss of [false, true]) {
    const id = 200 + (dss ? 1 : 0);
    for (const setting of plan(id, dss)) {
      const o: LevelOut = { level, setting };
      levelRuns.push(o);
      const scenario: Scenario = { ...base, id: `level-${level}`, signalSplAt1m: level };
      levelJobs.push(sim.run({ scenario, runId: id, setting, seed: seedOf("level", level, id, setting.settingId) }).then((r) => void (o.result = r)));
    }
  }
}
levelJobs.length && void Promise.all(levelJobs).then(() => console.log(`  level sweep: ${levelRuns.length} runs · ${elapsed()}`));

await Promise.all(scenarioJobs);
await Promise.all(levelJobs);
await sim.close();

// ---------------------------------------------------------------------------
// CSVs, in the page's own format

if (write) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
}
for (const r of runs) {
  const summaries: SettingSummary[] = r.settings.map((s, i) => {
    const res = r.results[i] as SettingResult;
    const successRate = res.crcPass / res.expected;
    return {
      runId: r.runId, settingId: s.settingId, protocol: s.protocol, dss: s.dss, kind: s.kind, frameBytes: s.frameBytes, volume: s.volume,
      gapMs: s.gapMs, expected: res.expected, crcPass: res.crcPass, exact: res.exact, successRate, airtimeMs: res.airtimeMs,
      effectiveBytesPerSec: (s.frameBytes * successRate) / ((res.airtimeMs + s.gapMs) / 1000), observedMsPerFrame: null,
    };
  });
  // Like the page, the phone's summary only lists settings it heard; the sent log has all.
  const heard = summaries.filter((x) => x.crcPass > 0);
  const sent: SentFrame[] = r.settings.flatMap((s, i) =>
    Array.from({ length: s.count }, (_, index) => ({
      tMs: index, runId: r.runId, settingId: s.settingId, index, protocol: s.protocol, dss: s.dss, kind: s.kind, frameBytes: s.frameBytes,
      volume: s.volume, airtimeMs: (r.results[i] as SettingResult).airtimeMs,
    })),
  );
  const labels = { device: `simulated: ${r.scenario.devices.name}`, distance: r.scenario.distance, room: r.scenario.room };
  const stem = `${r.scenario.id}-dss-${r.dss ? "on" : "off"}`;
  if (write) {
    writeFileSync(join(outDir, `${stem}-summary.csv`), summaryCsv(labels, heard));
    writeFileSync(join(outDir, `${stem}-sent.csv`), sentCsv("simulated laptop", sent));
  }
}

// ---------------------------------------------------------------------------
// Reports

const date = new Date().toISOString().slice(0, 10);
let gateText = "";
if (write) {
  const loaded = loadDir(outDir);
  if (loaded.problems.length) throw new Error(loaded.problems.join("\n"));
  const pooled = pool(loaded.received, loaded.sent);
  const verdict = decide(pooled.rows, "quiet");
  gateText = renderReport({ files: loaded.files, pooled, verdict, room: "quiet", date, dirLabel: "docs/bench-sim/" })
    .replace("Generated by `pnpm spike:report`", "Generated by `pnpm spike:sim` (simulated channel, §3b)");
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const fmt1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : "—");

function levelsTable(): string {
  const lines = [
    `Signal level needed at 1 m (quiet room, typical devices), in dB SPL: the lowest level from which every level up to ${LEVELS.at(-1)} dB decoded at least 95% of ${FRAMES} frames. **Margin** is how far under the typical laptop's ${TYPICAL_DEVICES.signalSplAt1m} dB SPL that is; the weak profile plays at ${WEAK_DEVICES.signalSplAt1m} dB.`,
    "",
    `| protocol | DSS | ${SIZES.map((n) => `${n} B needs`).join(" | ")} | ${SIZES.map((n) => `${n} B margin`).join(" | ")} |`,
    `|---|---|${SIZES.map(() => "---").join("|")}|${SIZES.map(() => "---").join("|")}|`,
  ];
  for (const protocol of PROTOCOLS) {
    for (const dss of [false, true]) {
      const need = SIZES.map((bytes) => {
        const at = (level: number) => {
          const o = levelRuns.find((x) => x.level === level && x.setting.protocol === protocol && x.setting.dss === dss && x.setting.frameBytes === bytes);
          return o?.result ? o.result.exact / o.result.expected : 0;
        };
        let lowest: number | null = null;
        for (let i = LEVELS.length - 1; i >= 0; i--) {
          if (at(LEVELS[i] as number) >= 0.95) lowest = LEVELS[i] as number;
          else break;
        }
        return lowest;
      });
      const needCells = need.map((n) => (n === null ? `> ${LEVELS.at(-1)}` : `${n}`));
      const marginCells = need.map((n) => (n === null ? "none" : `${TYPICAL_DEVICES.signalSplAt1m - n} dB`));
      lines.push(`| ${protocol} | ${dss ? "on" : "off"} | ${needCells.join(" | ")} | ${marginCells.join(" | ")} |`);
    }
  }
  return lines.join("\n");
}

function conditionsTable(): string {
  const lines = [
    "Average signal-to-noise ratio in each band's frequencies as captured, from the runs above:",
    "",
    "| run | distance | room RT60 | background | devices | phone rate | clock mismatch | audible band SNR | ultrasound band SNR | settings at ≥95% |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const scenario of SCENARIOS) {
    const rs = runs.filter((r) => r.scenario.id === scenario.id);
    const all = rs.flatMap((r) => r.settings.map((s, i) => ({ s, res: r.results[i] as SettingResult })));
    const snr = (ultra: boolean) => {
      const xs = all.filter((x) => x.s.protocol.startsWith("ULTRASOUND_") === ultra).map((x) => x.res.snrDb);
      return xs.reduce((a, b) => a + b, 0) / xs.length;
    };
    const ok = all.filter((x) => x.res.exact / x.res.expected >= 0.95).length;
    lines.push(
      `| ${scenario.id} | ${scenario.distance} | ${(scenario.acoustics ?? LIVING_ROOM).rt60} s | ${scenario.noise} (${NOISE_SPL[scenario.noise]} dB SPL) | ${scenario.devices.name} | ${scenario.captureRate / 1000} kHz | ${scenario.devices.clockPpm} ppm | ${fmt1(snr(false))} dB | ${fmt1(snr(true))} dB | ${ok} / ${all.length} |`,
    );
  }
  const worst = runs.flatMap((r) => r.results).reduce((n, x) => n + x.corrupted, 0);
  lines.push("", `Frames that passed the CRC with wrong bytes, across every run: ${worst}.`);
  return lines.join("\n");
}

function bestPerScenario(): string {
  const lines = ["Fastest setting at ≥95% in each run (effective B/s = bytes × success ÷ (airtime + 150 ms)):", "", "| run | setting | success | effective B/s |", "|---|---|---|---|"];
  for (const scenario of SCENARIOS) {
    let best: { label: string; success: number; bps: number } | null = null;
    for (const r of runs.filter((x) => x.scenario.id === scenario.id)) {
      r.settings.forEach((s, i) => {
        const res = r.results[i] as SettingResult;
        const success = res.exact / res.expected;
        const bps = (s.frameBytes * success) / ((res.airtimeMs + s.gapMs) / 1000);
        if (success >= 0.95 && (!best || bps > best.bps)) best = { label: `${s.protocol}, ${s.frameBytes} B, DSS ${s.dss ? "on" : "off"}`, success, bps };
      });
    }
    const b = best as { label: string; success: number; bps: number } | null;
    lines.push(b ? `| ${scenario.id} | ${b.label} | ${pct(b.success)} | ${fmt1(b.bps)} |` : `| ${scenario.id} | none | — | — |`);
  }
  return lines.join("\n");
}

const levelsText = [
  `Generated by \`pnpm spike:sim\` on ${date}: ${runs.length} runs of ${runs[0]?.settings.length ?? 0} settings and a ${levelRuns.length}-run level sweep, ${FRAMES} frames each, in ${elapsed()}.`,
  "",
  conditionsTable(),
  "",
  bestPerScenario(),
  "",
  levelsTable(),
].join("\n");

console.log(`\n${gateText}\n\n${levelsText}\n`);
if (write) {
  let doc = readFileSync(docPath, "utf8");
  doc = spliceReport(doc, gateText, "sim");
  doc = spliceReport(doc, levelsText, "sim-levels");
  writeFileSync(docPath, doc);
  console.log(`Written to docs/bench-sim/ and ${docPath} (${elapsed()})`);
}
