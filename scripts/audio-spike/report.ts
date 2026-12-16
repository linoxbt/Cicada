// Gate A report: turns the spike's CSVs into the verdict and the settings Cicada ships with
// (SPEC §11 step 5, PHASES Phase 0). Pure functions; the CLI is report-cli.ts.
//
// Inputs, told apart by their header row, never by file name:
// - the phone's Summary CSV (SUMMARY_COLUMNS): one row per setting it heard at least once;
// - the laptop's Sent CSV (SENT_COLUMNS): one row per frame sent.
// A setting the phone never heard is missing from its summary. The sent log is what puts it
// back, at 0%, so a setting that failed completely cannot look better than one that half worked.

import { PROTOCOLS, SENT_COLUMNS, SUMMARY_COLUMNS, type FrameKind, type SpikeProtocol } from "./core";

/** Gate A (SPEC §21): at 1 m, at least 95% of frames, at least 8 B/s effective. */
export const GATE = { distanceM: 1, minSuccess: 0.95, minBytesPerSec: 8 } as const;
/** A setting needs this many frames sent at a condition before it can be chosen. */
export const MIN_FRAMES_TO_QUALIFY = 20;

// ---------------------------------------------------------------------------
// CSV reading (RFC 4180, as written by core.toCsv)

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // spreadsheet apps add a BOM
  while (i < src.length) {
    const ch = src[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      if (ch === "\r" && src[i + 1] === "\n") i++;
    } else cell += ch;
    i++;
  }
  if (quoted) throw new Error("unterminated quoted cell");
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

export type CsvKind = "summary" | "sent" | "other";

const sameColumns = (got: readonly string[] | undefined, want: readonly string[]) =>
  !!got && got.length === want.length && got.every((c, i) => c.trim() === want[i]);

export function csvKind(rows: readonly (readonly string[])[]): CsvKind {
  if (sameColumns(rows[0], SUMMARY_COLUMNS)) return "summary";
  if (sameColumns(rows[0], SENT_COLUMNS)) return "sent";
  return "other";
}

/** A row-level problem in an input file; the report lists these instead of guessing. */
export class CsvError extends Error {
  constructor(
    readonly source: string,
    readonly line: number,
    message: string,
  ) {
    super(`${source}:${line}: ${message}`);
  }
}

function fieldReader(source: string, columns: readonly string[], cells: readonly string[], line: number) {
  if (cells.length !== columns.length) throw new CsvError(source, line, `expected ${columns.length} cells, got ${cells.length}`);
  const raw = (name: string) => (cells[columns.indexOf(name)] as string).trim();
  return {
    str: raw,
    int(name: string): number {
      const v = raw(name);
      if (!/^-?\d+$/.test(v)) throw new CsvError(source, line, `${name} is not an integer: "${v}"`);
      return Number(v);
    },
    num(name: string): number | null {
      const v = raw(name);
      if (v === "") return null;
      const n = Number(v);
      if (!Number.isFinite(n)) throw new CsvError(source, line, `${name} is not a number: "${v}"`);
      return n;
    },
    bool(name: string): boolean {
      const v = raw(name);
      if (v !== "true" && v !== "false") throw new CsvError(source, line, `${name} is not true/false: "${v}"`);
      return v === "true";
    },
    protocol(): SpikeProtocol {
      const v = raw("protocol");
      if (!(PROTOCOLS as readonly string[]).includes(v)) throw new CsvError(source, line, `unknown protocol "${v}"`);
      return v as SpikeProtocol;
    },
    kind(): FrameKind {
      const v = raw("kind");
      if (v !== "random" && v !== "binary") throw new CsvError(source, line, `unknown kind "${v}"`);
      return v;
    },
  };
}

/** The parameters that make two rows the same setting, whichever run they came from. */
export interface SettingParams {
  protocol: SpikeProtocol;
  dss: boolean;
  kind: FrameKind;
  frameBytes: number;
  volume: number;
}

export interface ReceivedRow extends SettingParams {
  source: string;
  device: string;
  distance: string;
  room: string;
  runId: number;
  settingId: number;
  gapMs: number;
  expected: number;
  crcPass: number;
  exact: number;
  airtimeMs: number | null;
}

export function readSummary(source: string, rows: readonly (readonly string[])[]): ReceivedRow[] {
  return rows.slice(1).map((cells, i) => {
    const f = fieldReader(source, SUMMARY_COLUMNS, cells, i + 2);
    const r: ReceivedRow = {
      source,
      device: f.str("device"),
      distance: f.str("distance"),
      room: f.str("room"),
      runId: f.int("runId"),
      settingId: f.int("settingId"),
      protocol: f.protocol(),
      dss: f.bool("dss"),
      kind: f.kind(),
      frameBytes: f.int("frameBytes"),
      volume: f.int("volume"),
      gapMs: f.int("gapMs"),
      expected: f.int("expected"),
      crcPass: f.int("crcPass"),
      exact: f.int("exact"),
      airtimeMs: f.num("airtimeMs"),
    };
    if (r.expected <= 0 || r.crcPass < 0 || r.crcPass > r.expected || r.exact < 0 || r.exact > r.crcPass) {
      throw new CsvError(source, i + 2, `counts out of range: expected ${r.expected}, crcPass ${r.crcPass}, exact ${r.exact}`);
    }
    return r;
  });
}

/** What the laptop sent for one setting of one run. */
export interface SentSetting extends SettingParams {
  runId: number;
  settingId: number;
  framesSent: number;
  airtimeMs: number | null;
}

export function readSent(source: string, rows: readonly (readonly string[])[]): SentSetting[] {
  const out = new Map<string, SentSetting & { indices: Set<number> }>();
  rows.slice(1).forEach((cells, i) => {
    const f = fieldReader(source, SENT_COLUMNS, cells, i + 2);
    const runId = f.int("runId");
    const settingId = f.int("settingId");
    const key = `${runId}:${settingId}`;
    let s = out.get(key);
    if (!s) {
      s = {
        runId, settingId, protocol: f.protocol(), dss: f.bool("dss"), kind: f.kind(), frameBytes: f.int("frameBytes"),
        volume: f.int("volume"), airtimeMs: f.num("airtimeMs"), framesSent: 0, indices: new Set(),
      };
      out.set(key, s);
    }
    s.indices.add(f.int("index"));
    s.framesSent = s.indices.size;
  });
  return [...out.values()].map(({ indices: _, ...s }) => s);
}

// ---------------------------------------------------------------------------
// Pooling and the verdict

/** "1m", "1 m", "100 cm", "0.5", "2M" → metres. Null for anything else ("near", ""). */
export function parseDistanceM(label: string): number | null {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*(m|cm)?\s*$/i.exec(label);
  if (!m) return null;
  const n = Number((m[1] as string).replace(",", "."));
  return (m[2] ?? "m").toLowerCase() === "cm" ? n / 100 : n;
}

export interface PooledRow extends SettingParams {
  distance: string;
  distanceM: number | null;
  room: string;
  runs: number;
  expected: number;
  crcPass: number;
  exact: number;
  /** exact / expected. Byte-exact frames only: a frame that passed the CRC with wrong bytes is a failure. */
  success: number;
  airtimeMs: number | null;
  gapMs: number | null;
  /** frameBytes × success / (airtime + gap), in B/s; null when airtime is unknown. */
  effectiveBps: number | null;
}

export interface Pooled {
  rows: PooledRow[];
  /** Settings the phone never heard, added from the sent logs at 0%. */
  filledFromSent: number;
  /** Sent runs with no summary at all: no labels to place them by. */
  unmatchedRuns: number[];
  /** Summary rows whose run has no sent log (fine: the summary is complete for what was heard). */
  runsWithoutSentLog: number[];
  /** Every run came from the acoustic simulator (device label "simulated: ..."), none from real air. */
  simulatedOnly: boolean;
}

const paramsKey = (p: SettingParams) => `${p.protocol}|${p.dss}|${p.kind}|${p.frameBytes}|${p.volume}`;
const conditionKey = (distance: string, room: string) => {
  const m = parseDistanceM(distance);
  return `${m ?? distance.trim().toLowerCase()}|${room.trim().toLowerCase()}`;
};

export function pool(received: readonly ReceivedRow[], sent: readonly SentSetting[]): Pooled {
  const heard = new Map(received.map((r) => [`${r.runId}:${r.settingId}`, r]));
  const runLabels = new Map<number, ReceivedRow>();
  for (const r of received) if (!runLabels.has(r.runId)) runLabels.set(r.runId, r);

  const all: ReceivedRow[] = [...received];
  let filledFromSent = 0;
  const unmatched = new Set<number>();
  for (const s of sent) {
    if (heard.has(`${s.runId}:${s.settingId}`)) continue;
    const labels = runLabels.get(s.runId);
    if (!labels) {
      unmatched.add(s.runId);
      continue;
    }
    filledFromSent++;
    all.push({
      ...s, source: "sent log", device: labels.device, distance: labels.distance, room: labels.room,
      gapMs: labels.gapMs, expected: s.framesSent, crcPass: 0, exact: 0,
    });
  }
  const sentRuns = new Set(sent.map((s) => s.runId));

  const groups = new Map<string, PooledRow & { runIds: Set<number> }>();
  for (const r of all) {
    const key = `${conditionKey(r.distance, r.room)}|${paramsKey(r)}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        protocol: r.protocol, dss: r.dss, kind: r.kind, frameBytes: r.frameBytes, volume: r.volume,
        distance: r.distance.trim(), distanceM: parseDistanceM(r.distance), room: r.room.trim(),
        runs: 0, expected: 0, crcPass: 0, exact: 0, success: 0, airtimeMs: r.airtimeMs, gapMs: r.gapMs,
        effectiveBps: null, runIds: new Set(),
      };
      groups.set(key, g);
    }
    g.runIds.add(r.runId);
    g.expected += r.expected;
    g.crcPass += r.crcPass;
    g.exact += r.exact;
    g.airtimeMs ??= r.airtimeMs;
    // Runs with different gaps can't share one B/s figure: the table shows "?" instead.
    if (g.gapMs !== r.gapMs) g.gapMs = null;
  }

  const rows = [...groups.values()].map(({ runIds, ...g }) => {
    const success = g.exact / g.expected;
    const effectiveBps =
      success === 0 ? 0 : g.airtimeMs === null || g.gapMs === null ? null : (g.frameBytes * success) / ((g.airtimeMs + g.gapMs) / 1000);
    return { ...g, runs: runIds.size, success, effectiveBps };
  });
  rows.sort(
    (a, b) =>
      (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity) ||
      a.room.localeCompare(b.room) ||
      PROTOCOLS.indexOf(a.protocol) - PROTOCOLS.indexOf(b.protocol) ||
      Number(a.dss) - Number(b.dss) ||
      a.kind.localeCompare(b.kind) ||
      a.frameBytes - b.frameBytes ||
      a.volume - b.volume,
  );
  return {
    rows,
    filledFromSent,
    unmatchedRuns: [...unmatched].sort((a, b) => a - b),
    runsWithoutSentLog: [...runLabels.keys()].filter((id) => !sentRuns.has(id)).sort((a, b) => a - b),
    simulatedOnly: received.length > 0 && received.every((r) => r.device.startsWith("simulated")),
  };
}

export interface Verdict {
  pass: boolean;
  /** Which rows the decision was taken from, in words. */
  basis: string;
  candidates: PooledRow[];
  best: PooledRow | null;
  /** Shown when nothing qualified: the closest row, for the retry plan. */
  closest: PooledRow | null;
  /** The chosen setting at every other condition it was tried in. */
  elsewhere: PooledRow[];
  /**
   * The passing setting whose worst result in the other conditions is best (ties: faster).
   * Shown as the fallback for rooms harder than the one the gate was decided in; null when
   * it is the chosen setting or nothing passes.
   */
  fallback: PooledRow | null;
  /** Worst success of each row's setting across the other conditions it was tried in (1 if none). */
  worstElsewhere: (r: PooledRow) => number;
  /** Settings for .env (SPEC §6); null when the gate fails. */
  env: { CICADA_PROTOCOL: SpikeProtocol; CICADA_DSS: "on" | "off"; CICADA_VOLUME: number; CICADA_FRAME_MAX: number } | null;
}

/**
 * Applies SPEC §11: the best effective B/s among random-payload settings at 1 m with at least
 * 95% success, from at least MIN_FRAMES_TO_QUALIFY frames. Rooms are filtered by `room`
 * (substring, case ignored), so the background-talk runs, which only cover the two best settings,
 * don't penalise those two against the rest. If no 1 m row matches the room, all 1 m rows count.
 */
export function decide(rows: readonly PooledRow[], room = "quiet"): Verdict {
  const atGate = rows.filter((r) => r.distanceM === GATE.distanceM && r.kind === "random");
  const inRoom = atGate.filter((r) => r.room.toLowerCase().includes(room.toLowerCase()));
  const pool1m = inRoom.length ? inRoom : atGate;
  const basis = inRoom.length
    ? `random-payload settings at ${GATE.distanceM} m in rooms labelled "${room}"`
    : atGate.length
      ? `random-payload settings at ${GATE.distanceM} m (no room labelled "${room}", so every room)`
      : `no rows at ${GATE.distanceM} m`;
  const candidates = pool1m.filter((r) => r.expected >= MIN_FRAMES_TO_QUALIFY && r.success >= GATE.minSuccess && r.effectiveBps !== null);
  const others = (r: PooledRow) => rows.filter((o) => o !== r && paramsKey(o) === paramsKey(r));
  const worstElsewhere = (r: PooledRow) => others(r).reduce((m, o) => Math.min(m, o.success), 1);
  const meanElsewhere = (r: PooledRow) => {
    const o = others(r);
    return o.length ? o.reduce((t, x) => t + x.success, 0) / o.length : 1;
  };
  // Fastest first. Equal speeds (same protocol and size, e.g. DSS on and off) go to the setting
  // that held up better everywhere else (worst case, then average), then to the higher success here.
  const ranked = [...candidates].sort(
    (a, b) =>
      (b.effectiveBps ?? 0) - (a.effectiveBps ?? 0) > 1e-9 || (a.effectiveBps ?? 0) - (b.effectiveBps ?? 0) > 1e-9
        ? (b.effectiveBps ?? 0) - (a.effectiveBps ?? 0)
        : worstElsewhere(b) - worstElsewhere(a) || meanElsewhere(b) - meanElsewhere(a) || b.success - a.success,
  );
  const best = ranked[0] ?? null;
  const closest = best
    ? null
    : pool1m.reduce<PooledRow | null>((b, r) => (!b || r.success > b.success || (r.success === b.success && (r.effectiveBps ?? 0) > (b.effectiveBps ?? 0)) ? r : b), null);
  const pass = !!best && (best.effectiveBps ?? 0) >= GATE.minBytesPerSec;
  const elsewhere = best ? rows.filter((r) => r !== best && paramsKey(r) === paramsKey(best)) : [];
  const fast = candidates.filter((r) => (r.effectiveBps ?? 0) >= GATE.minBytesPerSec);
  const sturdiest = [...fast].sort((a, b) => worstElsewhere(b) - worstElsewhere(a) || (b.effectiveBps ?? 0) - (a.effectiveBps ?? 0))[0] ?? null;
  const fallback = pass && sturdiest && best && sturdiest !== best && worstElsewhere(sturdiest) > worstElsewhere(best) ? sturdiest : null;
  return {
    pass,
    basis,
    candidates,
    best,
    closest,
    elsewhere,
    fallback,
    worstElsewhere,
    env:
      pass && best
        ? { CICADA_PROTOCOL: best.protocol, CICADA_DSS: best.dss ? "on" : "off", CICADA_VOLUME: best.volume, CICADA_FRAME_MAX: best.frameBytes }
        : null,
  };
}

// ---------------------------------------------------------------------------
// Markdown

/** Marker pair for a generated section; the default section holds the over-the-air verdict. */
export const markers = (section?: string) => {
  const tag = section ? `spike:report:${section}` : "spike:report";
  return { start: `<!-- ${tag}:start -->`, end: `<!-- ${tag}:end -->` };
};
export const REPORT_START = markers().start;
export const REPORT_END = markers().end;

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const bps = (x: number | null) => (x === null ? "?" : x.toFixed(1));
const setting = (r: SettingParams) => `${r.protocol}, ${r.frameBytes} B, DSS ${r.dss ? "on" : "off"}, volume ${r.volume}`;

export interface ReportInput {
  files: { name: string; kind: CsvKind }[];
  pooled: Pooled;
  verdict: Verdict;
  room: string;
  date: string;
  /** The input folder as the reader should see it, e.g. `docs/bench/`. */
  dirLabel: string;
}

export function renderReport({ files, pooled, verdict, room, date, dirLabel }: ReportInput): string {
  const out: string[] = [];
  const used = files.filter((f) => f.kind !== "other");
  out.push(
    `Generated by \`pnpm spike:report\` on ${date} from ${used.length} file${used.length === 1 ? "" : "s"} in \`${dirLabel}\` ` +
      `(${used.filter((f) => f.kind === "summary").length} summary, ${used.filter((f) => f.kind === "sent").length} sent). ` +
      "Success counts byte-exact frames only. Repeated runs of a setting at the same distance and room are pooled.",
    "",
  );
  const n = pooled.filledFromSent;
  if (n) out.push(`- ${n} setting${n === 1 ? "" : "s"} the phone never heard ${n === 1 ? "was" : "were"} added from the sent logs at 0%.`);
  if (pooled.unmatchedRuns.length) out.push(`- Sent runs with no phone summary, left out because they have no distance or room: ${pooled.unmatchedRuns.join(", ")}.`);
  if (pooled.runsWithoutSentLog.length) out.push(`- Runs with no sent log (settings the phone heard nothing of may be missing): ${pooled.runsWithoutSentLog.join(", ")}.`);
  const corrupted = pooled.rows.filter((r) => r.crcPass > r.exact);
  if (corrupted.length) out.push(`- Frames that passed the CRC with wrong bytes, counted as failures: ${corrupted.reduce((n, r) => n + r.crcPass - r.exact, 0)}.`);
  if (out[out.length - 1] !== "") out.push("");

  out.push("#### Results", "", "| distance | room | protocol | DSS | kind | bytes | vol | runs | exact / sent | success | effective B/s |", "|---|---|---|---|---|---|---|---|---|---|---|");
  for (const r of pooled.rows) {
    out.push(
      `| ${r.distance} | ${r.room} | ${r.protocol} | ${r.dss ? "on" : "off"} | ${r.kind} | ${r.frameBytes} | ${r.volume} | ${r.runs} | ${r.exact} / ${r.expected} | ${pct(r.success)} | ${bps(r.effectiveBps)} |`,
    );
  }
  out.push("", "#### Decision", "");
  out.push(
    `Rule (SPEC §11): the best effective B/s among ${verdict.basis}, with at least ${GATE.minSuccess * 100}% success over at least ${MIN_FRAMES_TO_QUALIFY} frames. ` +
      `Gate A passes if that reaches ${GATE.minBytesPerSec} B/s.`,
    "",
  );
  const { best, closest } = verdict;
  if (verdict.pass && best && verdict.env) {
    // A pass from the acoustic simulator is not a pass over real air (audit A12): say which it is.
    out.push(
      pooled.simulatedOnly
        ? `**Gate A (simulated room): passed.** ${setting(best)}: ${pct(best.success)} success, ${bps(best.effectiveBps)} B/s effective. ` +
            "Every run here is from the acoustic simulator, not real air: the real-air verdict needs a laptop and phone."
        : `**Gate A: passed.** ${setting(best)}: ${pct(best.success)} success, ${bps(best.effectiveBps)} B/s effective.`,
      "",
    );
    for (const r of verdict.elsewhere) out.push(`- Same setting at ${r.distance}, ${r.room}: ${pct(r.success)} (${r.exact} / ${r.expected}).`);
    if (verdict.elsewhere.length) out.push("");
    out.push("Settings for `.env`:", "", "```", ...Object.entries(verdict.env).map(([k, v]) => `${k}=${v}`), "```");
    const fb = verdict.fallback;
    if (fb) {
      out.push(
        "",
        `**Fallback for harder rooms:** ${setting(fb)}, ${bps(fb.effectiveBps)} B/s here and at least ${pct(verdict.worstElsewhere(fb))} in every other condition tried ` +
          `(the chosen setting's worst is ${pct(verdict.worstElsewhere(best))}). Switching is a change to \`CICADA_PROTOCOL\`, \`CICADA_DSS\` and \`CICADA_FRAME_MAX\`.`,
      );
    }
  } else if (best) {
    out.push(
      `**Gate A: failed on speed.** The best setting at ${GATE.minSuccess * 100}% or better, ${setting(best)}, delivers ${bps(best.effectiveBps)} B/s, under ${GATE.minBytesPerSec} B/s. ` +
        "Retry on Dec 13 with larger frames or a faster protocol at that distance (SPEC §21).",
    );
  } else {
    out.push(`**Gate A: failed.** No setting reached ${GATE.minSuccess * 100}% success.`);
    if (closest) out.push("", `Closest: ${setting(closest)} at ${pct(closest.success)} (${closest.exact} / ${closest.expected}).`);
    out.push("", "Retry on Dec 13 with DSS, smaller frames, ultrasound or the phone closer (SPEC §21). Still failing by the end of Dec 13: switch to Tell.");
  }
  if (room !== "quiet") out.push("", `Room filter: "${room}".`);
  out.push(...worstCaseTable(pooled.rows, verdict));
  return out.join("\n");
}

/**
 * Every setting that qualified at the gate, with its success in each condition tried, fastest
 * first: the chosen setting's robustness at a glance. Empty when only one condition was run.
 */
function worstCaseTable(rows: readonly PooledRow[], verdict: Verdict): string[] {
  const conditions = [...new Map(rows.map((r) => [`${r.distance}|${r.room}`, r])).values()].map((r) => ({ distance: r.distance, room: r.room }));
  if (conditions.length < 2 || verdict.candidates.length === 0) return [];
  const ranked = [...verdict.candidates].sort((a, b) => (b.effectiveBps ?? 0) - (a.effectiveBps ?? 0) || verdict.worstElsewhere(b) - verdict.worstElsewhere(a));
  const out = [
    "",
    "#### Qualifying settings in every condition",
    "",
    `Success of each setting that qualified, in every condition it was tried, fastest first. — means not tried.`,
    "",
    `| setting | B/s | ${conditions.map((c) => `${c.distance} ${c.room}`).join(" | ")} | worst |`,
    `|---|---|${conditions.map(() => "---").join("|")}|---|`,
  ];
  for (const r of ranked) {
    const cells = conditions.map((c) => {
      const o = rows.find((x) => x.distance === c.distance && x.room === c.room && paramsKey(x) === paramsKey(r));
      return o ? pct(o.success).replace(".0%", "%") : "—";
    });
    const mark = r === verdict.best ? " (chosen)" : r === verdict.fallback ? " (fallback)" : "";
    out.push(`| ${r.protocol}, ${r.frameBytes} B, DSS ${r.dss ? "on" : "off"}${mark} | ${bps(r.effectiveBps)} | ${cells.join(" | ")} | ${pct(Math.min(r.success, verdict.worstElsewhere(r))).replace(".0%", "%")} |`);
  }
  return out;
}

/** Replaces the text between a section's markers. Throws if they are missing, repeated or out of order. */
export function spliceReport(doc: string, report: string, section?: string): string {
  const { start, end } = markers(section);
  const a = doc.indexOf(start);
  const b = doc.indexOf(end);
  if (a < 0 || b < 0 || b < a || doc.indexOf(start, a + 1) >= 0) throw new Error(`${start} markers missing or repeated`);
  return `${doc.slice(0, a + start.length)}\n${report}\n${doc.slice(b)}`;
}
