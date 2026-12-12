// pnpm gate:c [--seeds 10] [--quick] [--no-write]
//
// Gate C in the simulated room (SPEC §17, Dec 15): the full first screen, sent by the real
// link engines through AudioTransport, laptop to phone and back, as sound. The gate runs at
// 1 m in a quiet room with typical devices; the other conditions of the over-the-air
// procedure run too, for information. Writes docs/bench-sim/gate-c.md and .json.

import { mkdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { type AudioConfig, DEFAULT_AUDIO_CONFIG, protocolLabel } from "@cicada/transport-audio";
import { LIVING_ROOM, NOISE_SPL, type Scenario } from "./channel";
import { FIRST_SCREEN, type TrialOptions, type TrialResult } from "./gate-c";
import { SCENARIOS } from "./scenarios";
import { makePool } from "./workers";

const args = process.argv.slice(2);
const quick = args.includes("--quick");
const write = !args.includes("--no-write");
const seedsArg = args.indexOf("--seeds");
const GATE_SEEDS = seedsArg >= 0 ? Number(args[seedsArg + 1]) : quick ? 3 : 10;
const OTHER_SEEDS = quick ? 1 : 3;
const GATE_ID = "1m-quiet";
const FIRST_PASS_BAR = 0.9;

const root = resolve(import.meta.dirname, "../..");
const outDir = join(root, "docs/bench-sim");
const started = Date.now();
const elapsed = () => `${((Date.now() - started) / 1000).toFixed(0)} s`;

// The fallback for a very reverberant room: the protocol the Gate A simulation found best there.
const LIVE_FALLBACK: AudioConfig = { ...DEFAULT_AUDIO_CONFIG, protocol: "ULTRASOUND_NORMAL" };
// Phase 5's exit: the phone's microphone covered for one statement (the laptop's 5th
// transmission: HELLO, then statements), recovered through NACK.
export const COVER_ID = "1m-quiet, mic covered";
const COVER_TX = 5;
const ROWS: { label: string; scenario: Scenario; config?: AudioConfig; coverTx?: number }[] = [
  ...SCENARIOS.map((scenario) => ({ label: scenario.id, scenario })),
  { label: "1m-live, ULTRASOUND_NORMAL", scenario: SCENARIOS.find((s) => s.id === "1m-live")!, config: LIVE_FALLBACK },
  { label: COVER_ID, scenario: SCENARIOS.find((s) => s.id === GATE_ID)!, coverTx: COVER_TX },
];

const jobs: TrialOptions[] = [];
for (const r of ROWS) {
  const n = r.label === GATE_ID ? GATE_SEEDS : OTHER_SEEDS;
  for (let i = 0; i < n; i++) jobs.push({ scenario: r.scenario, label: r.label, seed: 1000 + i * 7919 + r.scenario.id.length, ...(r.config ? { config: r.config } : {}), ...(r.coverTx ? { coverTx: r.coverTx } : {}) });
}
const workers = Math.max(1, Math.min(availableParallelism(), jobs.length));
const pool = makePool<TrialOptions, TrialResult>(new URL("./gate-c-worker.ts", import.meta.url), workers);
console.log(`gate:c · ${jobs.length} trials · ${workers} workers · ${protocolLabel(DEFAULT_AUDIO_CONFIG.protocol)}, DSS ${DEFAULT_AUDIO_CONFIG.dss ? "on" : "off"}, volume ${DEFAULT_AUDIO_CONFIG.volume}, frames ≤ ${DEFAULT_AUDIO_CONFIG.frameMax} B`);

let done = 0;
const results = await Promise.all(
  jobs.map((job) =>
    pool.run(job).then((r) => {
      done++;
      const fp = `${r.stmtFirstPass}/${r.stmtFrames}`;
      console.log(`[${elapsed()}] ${done}/${jobs.length} ${r.scenarioId} seed ${r.seed}: first pass ${fp}, ${r.exact ? "complete" : "INCOMPLETE"} in ${r.completeS?.toFixed(1) ?? "—"} s, ${r.nackRounds} NACK round(s)`);
      return r;
    }),
  ),
);
await pool.close();

// ---------------------------------------------------------------------------

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const med = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const s1 = (x: number | null) => (x === null ? "—" : x.toFixed(1));

interface Row {
  id: string;
  trials: number;
  firstPass: number;
  worstFirstPass: number;
  complete: number;
  rounds: number;
  medComplete: number | null;
  maxComplete: number | null;
  medAck: number | null;
  falseBusy: number;
}

function row(id: string): Row {
  const rs = results.filter((r) => r.scenarioId === id);
  const frames = rs.reduce((n, r) => n + r.stmtFrames, 0);
  const ok = rs.reduce((n, r) => n + r.stmtFirstPass, 0);
  const times = rs.filter((r) => r.exact && r.completeS !== null).map((r) => r.completeS as number);
  return {
    id,
    trials: rs.length,
    firstPass: frames ? ok / frames : 0,
    worstFirstPass: Math.min(...rs.map((r) => (r.stmtFrames ? r.stmtFirstPass / r.stmtFrames : 0))),
    complete: rs.filter((r) => r.exact).length,
    rounds: rs.reduce((n, r) => n + r.nackRounds, 0),
    medComplete: med(times),
    maxComplete: times.length ? Math.max(...times) : null,
    medAck: med(rs.filter((r) => r.ackS !== null).map((r) => r.ackS as number)),
    falseBusy: rs.reduce((n, r) => n + r.phoneFalseBusyS, 0) / Math.max(1, rs.length),
  };
}

const rows = ROWS.map((r) => row(r.label));
const gate = rows.find((r) => r.id === GATE_ID)!;
const pass = gate.complete === gate.trials && gate.firstPass >= FIRST_PASS_BAR;
const date = new Date().toISOString().slice(0, 10);

/** Phase 5's exit: did covering the microphone lose a statement, and did NACK bring it back? */
function coverLine(): string {
  const rs = results.filter((r) => r.scenarioId === COVER_ID);
  if (!rs.length) return "";
  const lost = rs.filter((r) => r.stmtFirstPass < r.stmtFrames);
  const recovered = lost.filter((r) => r.exact && r.nackRounds >= 1);
  return `\n**Mic covered (Phase 5 exit, simulated):** in ${lost.length} of ${rs.length} trials the covered statement was lost, and ${recovered.length} of those ${lost.length} recovered it exactly through NACK${recovered.length ? `, in ${s1(med(recovered.map((r) => r.completeS as number)))} s median` : ""}.`;
}

const lines = [
  `Generated by \`pnpm gate:c\` on ${date} (simulated room, not over the air). ${protocolLabel(DEFAULT_AUDIO_CONFIG.protocol)}, DSS ${DEFAULT_AUDIO_CONFIG.dss ? "on" : "off"}, volume ${DEFAULT_AUDIO_CONFIG.volume}, frames up to ${DEFAULT_AUDIO_CONFIG.frameMax} B. The message is the reference first screen: ${FIRST_SCREEN.length} statements.`,
  "",
  `**Gate C (simulated): ${pass ? "PASS" : "FAIL"}.** At ${GATE_ID}, ${gate.complete} of ${gate.trials} trials delivered the full first screen exactly; ${pct(gate.firstPass)} of statement frames passed first time (bar: ${pct(FIRST_PASS_BAR)}; worst trial ${pct(gate.worstFirstPass)}).`,
  coverLine(),
  "",
  "| Condition | Room RT60 | Noise | Devices | Phone rate | Trials | First-pass frames | Worst trial | Complete | NACK rounds | Screen complete, median (max) | ACK heard, median | Phone false busy per trial |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ...rows.map((r) => {
    const s = ROWS.find((x) => x.label === r.id)!.scenario;
    return `| ${r.id}${r.id === GATE_ID ? " (gate)" : ""} | ${(s.acoustics ?? LIVING_ROOM).rt60} s | ${s.noise} (${NOISE_SPL[s.noise]} dB SPL) | ${s.devices.name} | ${s.captureRate / 1000} kHz | ${r.trials} | ${pct(r.firstPass)} | ${pct(r.worstFirstPass)} | ${r.complete}/${r.trials} | ${r.rounds} | ${s1(r.medComplete)} s (${s1(r.maxComplete)} s) | ${s1(r.medAck)} s | ${r.falseBusy.toFixed(1)} s |`;
  }),
];
const md = lines.join("\n");
console.log(`\n${md}\n\n${elapsed()}`);
if (write) {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "gate-c.md"), `${md}\n`);
  writeFileSync(join(outDir, "gate-c.json"), `${JSON.stringify({ date, config: DEFAULT_AUDIO_CONFIG, results }, null, 2)}\n`);
}
process.exitCode = pass ? 0 : 1;
