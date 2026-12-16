// The Gate A report reads exactly what the spike page writes, so these tests build their CSVs
// with the page's own writers (summaryCsv, sentCsv) rather than hand-typed text.

import { describe, expect, it } from "vitest";
import { sentCsv, summaryCsv, type RunLabels, type SentFrame, type SettingSummary, type SpikeProtocol } from "./core";
import {
  CsvError, GATE, MIN_FRAMES_TO_QUALIFY, REPORT_END, REPORT_START, csvKind, decide, parseCsv, parseDistanceM, pool,
  readSent, readSummary, renderReport, spliceReport,
} from "./report";

// Exact airtimes at 48 kHz (BENCHMARKS.md §1).
const AIRTIME: Record<string, number> = { "AUDIBLE_FAST:20": 2091, "AUDIBLE_FAST:60": 4395, "AUDIBLE_FASTEST:60": 2539, "AUDIBLE_NORMAL:20": 2795, "AUDIBLE_NORMAL:60": 6251 };

interface Spec {
  runId: number;
  settingId: number;
  protocol: SpikeProtocol;
  frameBytes: number;
  dss?: boolean;
  sent?: number;
  heard: number;
  corrupted?: number;
}

const summary = (s: Spec): SettingSummary => {
  const airtimeMs = AIRTIME[`${s.protocol}:${s.frameBytes}`] ?? null;
  const expected = s.sent ?? 20;
  const successRate = s.heard / expected;
  return {
    runId: s.runId, settingId: s.settingId, protocol: s.protocol, dss: s.dss ?? false, kind: "random", frameBytes: s.frameBytes,
    volume: 25, gapMs: 150, expected, crcPass: s.heard, exact: s.heard - (s.corrupted ?? 0), successRate,
    airtimeMs, effectiveBytesPerSec: airtimeMs === null ? null : (s.frameBytes * successRate) / ((airtimeMs + 150) / 1000),
    observedMsPerFrame: null,
  };
};

const sentFrames = (s: Spec): SentFrame[] =>
  Array.from({ length: s.sent ?? 20 }, (_, index) => ({
    tMs: index * 1000, runId: s.runId, settingId: s.settingId, index, protocol: s.protocol, dss: s.dss ?? false, kind: "random" as const,
    frameBytes: s.frameBytes, volume: 25, airtimeMs: AIRTIME[`${s.protocol}:${s.frameBytes}`] ?? 0,
  }));

/** One run as both files would hold it: the phone lists only settings it heard. */
function run(labels: RunLabels, specs: Spec[]) {
  const phone = parseCsv(summaryCsv(labels, specs.filter((s) => s.heard > 0).map(summary)));
  const laptop = parseCsv(sentCsv("laptop", specs.flatMap(sentFrames)));
  return { received: readSummary("phone.csv", phone), sent: readSent("laptop.csv", laptop) };
}

const quiet1m: RunLabels = { device: "pixel", distance: "1m", room: "quiet" };

describe("CSV reading", () => {
  it("round-trips quotes, commas, newlines and a spreadsheet BOM", () => {
    const text = '﻿a,b,c\r\n"x, y","say ""hi""","two\nlines"\r\n,,\r\n';
    expect(parseCsv(text)).toEqual([["a", "b", "c"], ["x, y", 'say "hi"', "two\nlines"], ["", "", ""]]);
  });

  it("rejects an unterminated quote", () => {
    expect(() => parseCsv('a,"b\n')).toThrow(/unterminated/);
  });

  it("tells summary and sent files apart by header, not by name", () => {
    const { received, sent } = run(quiet1m, [{ runId: 1, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 20, heard: 20 }]);
    expect(received).toHaveLength(1);
    expect(sent).toEqual([expect.objectContaining({ runId: 1, settingId: 0, framesSent: 20, airtimeMs: 2091 })]);
    expect(csvKind(parseCsv(summaryCsv(quiet1m, [])))).toBe("summary");
    expect(csvKind(parseCsv(sentCsv("laptop", [])))).toBe("sent");
    expect(csvKind(parseCsv("device,tMs,decoder\r\n"))).toBe("other");
  });

  it("names the file and line of a bad row instead of guessing", () => {
    const rows = parseCsv(summaryCsv(quiet1m, [summary({ runId: 1, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 20, heard: 5 })]));
    const bad = rows.map((r) => [...r]);
    bad[1]![bad[0]!.indexOf("protocol")] = "AUDIBLE_TURBO";
    expect(() => readSummary("phone.csv", bad)).toThrow(new CsvError("phone.csv", 2, 'unknown protocol "AUDIBLE_TURBO"'));
    const counts = rows.map((r) => [...r]);
    counts[1]![counts[0]!.indexOf("crcPass")] = "99";
    expect(() => readSummary("phone.csv", counts)).toThrow(/counts out of range/);
  });

  it("counts each sent frame index once, even if a frame was logged twice", () => {
    const frames = sentFrames({ runId: 3, settingId: 1, protocol: "AUDIBLE_FAST", frameBytes: 20, heard: 0, sent: 5 });
    const [s] = readSent("laptop.csv", parseCsv(sentCsv("laptop", [...frames, frames[0]!])));
    expect(s?.framesSent).toBe(5);
  });
});

describe("distance labels", () => {
  it.each([
    ["1m", 1], ["1 m", 1], ["100cm", 1], ["100 CM", 1], ["0.5m", 0.5], ["0,5 m", 0.5], ["2", 2], ["near", null], ["", null],
  ])("%j → %j", (label, metres) => expect(parseDistanceM(label)).toBe(metres));
});

describe("pooling", () => {
  it("adds settings the phone never heard back from the sent log, at 0%", () => {
    const { received, sent } = run(quiet1m, [
      { runId: 1, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 20, heard: 19 },
      { runId: 1, settingId: 1, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 0 },
    ]);
    const p = pool(received, sent);
    expect(p.filledFromSent).toBe(1);
    const silent = p.rows.find((r) => r.frameBytes === 60);
    expect(silent).toMatchObject({ distance: "1m", room: "quiet", expected: 20, exact: 0, success: 0, effectiveBps: 0 });
  });

  it("pools repeated runs of one setting at one condition, whatever the label spelling", () => {
    const a = run(quiet1m, [{ runId: 1, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 20, heard: 20 }]);
    const b = run({ device: "pixel", distance: "100 cm", room: "Quiet" }, [{ runId: 2, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 20, heard: 18 }]);
    const p = pool([...a.received, ...b.received], [...a.sent, ...b.sent]);
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]).toMatchObject({ runs: 2, expected: 40, exact: 38, success: 0.95 });
    // 20 B × 0.95 / (2.091 s + 0.15 s)
    expect(p.rows[0]!.effectiveBps).toBeCloseTo((20 * 0.95) / 2.241, 6);
  });

  it("counts a frame that passed the CRC with wrong bytes as a failure", () => {
    const { received, sent } = run(quiet1m, [{ runId: 1, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 20, heard: 20, corrupted: 2 }]);
    expect(pool(received, sent).rows[0]).toMatchObject({ crcPass: 20, exact: 18, success: 0.9 });
  });

  it("reports sent runs it cannot place, and phone runs with no sent log", () => {
    const a = run(quiet1m, [{ runId: 1, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 20, heard: 20 }]);
    const orphanSent = readSent("laptop.csv", parseCsv(sentCsv("laptop", sentFrames({ runId: 9, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 20, heard: 0 }))));
    const p = pool(a.received, orphanSent);
    expect(p.unmatchedRuns).toEqual([9]);
    expect(p.runsWithoutSentLog).toEqual([1]);
  });
});

describe("Gate A decision", () => {
  const sweep = (labels: RunLabels, runId: number, heard: [number, number, number, number]) =>
    run(labels, [
      { runId, settingId: 0, protocol: "AUDIBLE_NORMAL", frameBytes: 20, heard: heard[0] },
      { runId, settingId: 1, protocol: "AUDIBLE_FAST", frameBytes: 20, heard: heard[1] },
      { runId, settingId: 2, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: heard[2] },
      { runId, settingId: 3, protocol: "AUDIBLE_FASTEST", frameBytes: 60, heard: heard[3], dss: true },
    ]);
  const decideFrom = (...runs: ReturnType<typeof sweep>[]) => {
    const p = pool(runs.flatMap((r) => r.received), runs.flatMap((r) => r.sent));
    return { p, v: decide(p.rows) };
  };

  it("picks the fastest setting at ≥95% and sets .env from it", () => {
    // FASTEST 60 B at 18/20 is faster on paper but under 95%; FAST 60 B at 19/20 wins.
    const { v } = decideFrom(sweep(quiet1m, 1, [20, 20, 19, 18]));
    expect(v.best).toMatchObject({ protocol: "AUDIBLE_FAST", frameBytes: 60 });
    expect(v.best!.effectiveBps).toBeCloseTo((60 * 0.95) / 4.545, 6);
    expect(v.pass).toBe(true);
    expect(v.env).toEqual({ CICADA_PROTOCOL: "AUDIBLE_FAST", CICADA_DSS: "off", CICADA_VOLUME: 25, CICADA_FRAME_MAX: 60 });
  });

  it("carries DSS into .env when the winner used it", () => {
    const { v } = decideFrom(sweep(quiet1m, 1, [20, 20, 19, 20]));
    expect(v.env).toMatchObject({ CICADA_PROTOCOL: "AUDIBLE_FASTEST", CICADA_DSS: "on", CICADA_FRAME_MAX: 60 });
  });

  it("decides on quiet 1 m runs only, so the talk run can't penalise the two settings it covers", () => {
    const talk = run({ device: "pixel", distance: "1m", room: "talk" }, [{ runId: 2, settingId: 0, protocol: "AUDIBLE_FASTEST", frameBytes: 60, heard: 10, dss: true }]);
    const far = sweep({ device: "pixel", distance: "2m", room: "quiet" }, 3, [20, 20, 20, 20]);
    const { v } = decideFrom(sweep(quiet1m, 1, [20, 20, 19, 20]), talk, far);
    expect(v.best).toMatchObject({ protocol: "AUDIBLE_FASTEST", room: "quiet", distanceM: 1 });
    // The chosen setting's results elsewhere are listed for the write-up.
    expect(v.elsewhere.map((r) => `${r.distance} ${r.room} ${r.exact}/${r.expected}`).sort()).toEqual(["1m talk 10/20", "2m quiet 20/20"]);
  });

  it("falls back to every 1 m room when none is labelled quiet", () => {
    const { v } = decideFrom(sweep({ device: "pixel", distance: "1m", room: "lab" }, 1, [20, 20, 20, 20]));
    expect(v.basis).toMatch(/every room/);
    expect(v.pass).toBe(true);
  });

  it("breaks a speed tie in favour of the setting that held up elsewhere", () => {
    // FAST 60 B with DSS off and on: same speed at 1 m quiet; DSS on survives the talk run better.
    const quiet = run(quiet1m, [
      { runId: 1, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 20 },
      { runId: 1, settingId: 1, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 20, dss: true },
    ]);
    const talk = run({ device: "pixel", distance: "1m", room: "talk" }, [
      { runId: 2, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 12 },
      { runId: 2, settingId: 1, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 20, dss: true },
    ]);
    const { v } = decideFrom(quiet, talk);
    expect(v.best).toMatchObject({ protocol: "AUDIBLE_FAST", dss: true });
    expect(v.env?.CICADA_DSS).toBe("on");
  });

  it("when both tied settings fail somewhere, prefers the one that failed less on average", () => {
    const quiet = run(quiet1m, [
      { runId: 1, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 20 },
      { runId: 1, settingId: 1, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 20, dss: true },
    ]);
    const live = run({ device: "pixel", distance: "1m", room: "live room" }, [
      { runId: 2, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 0 },
      { runId: 2, settingId: 1, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 0, dss: true },
    ]);
    const talk = run({ device: "pixel", distance: "1m", room: "talk" }, [
      { runId: 3, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 19 },
      { runId: 3, settingId: 1, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 20, dss: true },
    ]);
    expect(decideFrom(quiet, live, talk).v.best).toMatchObject({ dss: true });
  });

  it("names a slower but sturdier fallback when the chosen setting breaks elsewhere", () => {
    const quiet = run(quiet1m, [
      { runId: 1, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 20 },
      { runId: 1, settingId: 1, protocol: "AUDIBLE_NORMAL", frameBytes: 60, heard: 20 },
      { runId: 1, settingId: 2, protocol: "AUDIBLE_NORMAL", frameBytes: 20, heard: 20 }, // sturdy but under 8 B/s
    ]);
    const live = run({ device: "pixel", distance: "1m", room: "live room" }, [
      { runId: 2, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 0 },
      { runId: 2, settingId: 1, protocol: "AUDIBLE_NORMAL", frameBytes: 60, heard: 19 },
      { runId: 2, settingId: 2, protocol: "AUDIBLE_NORMAL", frameBytes: 20, heard: 20 },
    ]);
    const { p, v } = decideFrom(quiet, live);
    expect(v.best).toMatchObject({ protocol: "AUDIBLE_FAST", frameBytes: 60 });
    expect(v.fallback).toMatchObject({ protocol: "AUDIBLE_NORMAL", frameBytes: 60 });
    expect(v.worstElsewhere(v.fallback!)).toBe(0.95);
    const md = renderReport({ files: [], pooled: p, verdict: v, room: "quiet", date: "2026-12-12", dirLabel: "docs/bench/" });
    expect(md).toContain("**Fallback for harder rooms:** AUDIBLE_NORMAL, 60 B, DSS off, volume 25, 9.4 B/s here and at least 95.0% in every other condition tried (the chosen setting's worst is 0.0%).");
    expect(md).toContain("| setting | B/s | 1m live room | 1m quiet | worst |");
    expect(md).toContain("| AUDIBLE_FAST, 60 B, DSS off (chosen) | 13.2 | 0% | 100% | 0% |");
    expect(md).toContain("| AUDIBLE_NORMAL, 60 B, DSS off (fallback) | 9.4 | 95% | 100% | 95% |");
  });

  it("offers no fallback, and no table, from a single condition", () => {
    const { p, v } = decideFrom(sweep(quiet1m, 1, [20, 20, 20, 20]));
    expect(v.fallback).toBeNull();
    const md = renderReport({ files: [], pooled: p, verdict: v, room: "quiet", date: "2026-12-12", dirLabel: "docs/bench/" });
    expect(md).not.toContain("Fallback for harder rooms");
    expect(md).not.toContain("Qualifying settings in every condition");
  });

  it(`ignores a setting tried with fewer than ${MIN_FRAMES_TO_QUALIFY} frames`, () => {
    const short = run(quiet1m, [{ runId: 1, settingId: 0, protocol: "AUDIBLE_FASTEST", frameBytes: 60, heard: 5, sent: 5 }]);
    const { v } = decideFrom(short);
    expect(v.best).toBeNull();
    expect(v.pass).toBe(false);
  });

  it("fails on reliability and names the closest setting", () => {
    const { v } = decideFrom(sweep(quiet1m, 1, [10, 17, 12, 15]));
    expect(v.pass).toBe(false);
    expect(v.env).toBeNull();
    expect(v.closest).toMatchObject({ protocol: "AUDIBLE_FAST", frameBytes: 20, exact: 17 });
  });

  it(`fails on speed when the only reliable setting is under ${GATE.minBytesPerSec} B/s`, () => {
    // NORMAL 20 B tops out at 6.8 B/s even at 100% (BENCHMARKS.md §1).
    const { v } = decideFrom(sweep(quiet1m, 1, [20, 15, 10, 10]));
    expect(v.best).toMatchObject({ protocol: "AUDIBLE_NORMAL", frameBytes: 20 });
    expect(v.best!.effectiveBps).toBeLessThan(GATE.minBytesPerSec);
    expect(v.pass).toBe(false);
    expect(v.env).toBeNull();
  });
});

describe("markdown", () => {
  const files = [{ name: "a.csv", kind: "summary" as const }, { name: "b.csv", kind: "sent" as const }, { name: "notes.csv", kind: "other" as const }];

  it("writes the table, the verdict and the .env block on a pass", () => {
    const r = run(quiet1m, [
      { runId: 1, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 20 },
      { runId: 1, settingId: 1, protocol: "AUDIBLE_FASTEST", frameBytes: 60, heard: 0 },
    ]);
    const pooled = pool(r.received, r.sent);
    const md = renderReport({ files, pooled, verdict: decide(pooled.rows), room: "quiet", date: "2026-12-12", dirLabel: "docs/bench/" });
    expect(md).toContain("from 2 files in `docs/bench/` (1 summary, 1 sent)");
    expect(md).toContain("1 setting the phone never heard was added from the sent logs at 0%");
    expect(md).toContain("| 1m | quiet | AUDIBLE_FAST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |");
    expect(md).toContain("| 1m | quiet | AUDIBLE_FASTEST | off | random | 60 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |");
    expect(md).toContain("**Gate A: passed.** AUDIBLE_FAST, 60 B, DSS off, volume 25: 100.0% success, 13.2 B/s effective.");
    expect(md).toContain("CICADA_PROTOCOL=AUDIBLE_FAST\nCICADA_DSS=off\nCICADA_VOLUME=25\nCICADA_FRAME_MAX=60");
  });

  it("says a pass from the simulator is not a pass over real air", () => {
    const r = run({ device: "simulated: pixel", distance: "1m", room: "quiet" }, [
      { runId: 1, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 20 },
    ]);
    const pooled = pool(r.received, r.sent);
    expect(pooled.simulatedOnly).toBe(true);
    const md = renderReport({ files, pooled, verdict: decide(pooled.rows), room: "quiet", date: "2026-12-12", dirLabel: "docs/bench/" });
    expect(md).toContain("**Gate A (simulated room): passed.**");
    expect(md).toContain("not real air");
    expect(md).not.toContain("**Gate A: passed.**");
  });

  it("points at the Dec 13 retry and Tell on a failure", () => {
    const r = run(quiet1m, [{ runId: 1, settingId: 0, protocol: "AUDIBLE_FAST", frameBytes: 60, heard: 12 }]);
    const pooled = pool(r.received, r.sent);
    const md = renderReport({ files, pooled, verdict: decide(pooled.rows), room: "quiet", date: "2026-12-12", dirLabel: "docs/bench/" });
    expect(md).toContain("**Gate A: failed.**");
    expect(md).toContain("Closest: AUDIBLE_FAST, 60 B, DSS off, volume 25 at 60.0% (12 / 20)");
    expect(md).toContain("switch to Tell");
    expect(md).not.toContain("CICADA_PROTOCOL=");
  });

  it("replaces only the text between the markers", () => {
    const doc = `# Doc\n\nbefore\n${REPORT_START}\nold\n${REPORT_END}\nafter\n`;
    const once = spliceReport(doc, "new report");
    expect(once).toBe(`# Doc\n\nbefore\n${REPORT_START}\nnew report\n${REPORT_END}\nafter\n`);
    expect(spliceReport(once, "newer")).toBe(`# Doc\n\nbefore\n${REPORT_START}\nnewer\n${REPORT_END}\nafter\n`);
    expect(() => spliceReport("no markers", "x")).toThrow(/markers/);
    expect(() => spliceReport(`${REPORT_END}\n${REPORT_START}`, "x")).toThrow(/markers/);
  });
});
