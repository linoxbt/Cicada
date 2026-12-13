import { describe, expect, it } from "vitest";
import { BREVITY_LIMIT, m2Acceptance, rankModels, renderMarkdown, scoreModel, type BenchRecord } from "./score";

function rec(model: string, promptId: number, run: number, over: Partial<BenchRecord> = {}): BenchRecord {
  return {
    model, promptId, run, callOk: true, raw: "root = Stack([])", program: "root = Stack([])", clean: true,
    errorCodes: [], unknownTools: [], unresolved: [], statementCount: 1, chars: 16, tokensIn: 5000, tokensOut: 100, ms: 2000, firstTokenMs: 400,
    ...over,
  };
}

/** `runs` runs of each of `prompts` prompts; `bad(promptId, run)` marks unclean runs. */
function grid(model: string, prompts: number, runs: number, bad: (p: number, r: number) => boolean = () => false, over: Partial<BenchRecord> = {}): BenchRecord[] {
  const out: BenchRecord[] = [];
  for (let p = 1; p <= prompts; p++) {
    for (let r = 1; r <= runs; r++) out.push(rec(model, p, r, bad(p, r) ? { ...over, clean: false, errorCodes: ["type-mismatch"] } : over));
  }
  return out;
}

describe("scoreModel", () => {
  it("counts clean runs per prompt and overall", () => {
    const s = scoreModel("a", grid("a", 2, 3, (p, r) => p === 2 && r === 1));
    expect(s).toMatchObject({ runs: 6, clean: 5, unclean: 1, callFailures: 0, meanTokensOut: 100 });
    expect(s.perPrompt).toEqual([
      { promptId: 1, runs: 3, clean: 3 },
      { promptId: 2, runs: 3, clean: 2 },
    ]);
    expect(s.worstPromptRate).toBeCloseTo(2 / 3);
    expect(s.errorCodeCounts).toEqual({ "type-mismatch": 1 });
  });

  it("counts failed calls and invented tools as causes, and leaves failed calls out of timing", () => {
    const s = scoreModel("a", [
      rec("a", 1, 1, { callOk: false, callError: "model_timeout", clean: false, ms: 90_000, tokensOut: null }),
      rec("a", 1, 2, { clean: false, unknownTools: ["find_clinics"] }),
      rec("b", 1, 1),
    ]);
    expect(s).toMatchObject({ runs: 2, callFailures: 1, unclean: 2, meanMs: 2000, meanTokensOut: 100 });
    expect(s.errorCodeCounts).toEqual({ "call-failed": 1, "unknown-tool": 1 });
  });

  it("counts first screens over the brevity limit, but not failed calls", () => {
    const s = scoreModel("a", [
      rec("a", 1, 1, { statementCount: BREVITY_LIMIT }),
      rec("a", 1, 2, { statementCount: BREVITY_LIMIT + 1 }),
      rec("a", 1, 3, { statementCount: 20, clean: false, errorCodes: ["type-mismatch"] }),
      rec("a", 1, 4, { statementCount: 30, callOk: false, clean: false }),
    ]);
    expect(s.overLong).toBe(2);
  });

  it("reports null mean tokens when the backend never sent usage", () => {
    expect(scoreModel("a", [rec("a", 1, 1, { tokensOut: null })]).meanTokensOut).toBeNull();
  });
});

describe("rankModels", () => {
  it("ranks by unclean rate first, then by output size", () => {
    const records = [
      ...grid("verbose-clean", 2, 2, () => false, { tokensOut: 300 }),
      ...grid("terse-clean", 2, 2, () => false, { tokensOut: 120 }),
      ...grid("terse-broken", 2, 2, (p) => p === 1, { tokensOut: 80 }),
    ];
    const ranked = rankModels(["verbose-clean", "terse-clean", "terse-broken"].map((m) => scoreModel(m, records)));
    expect(ranked.map((s) => s.model)).toEqual(["terse-clean", "verbose-clean", "terse-broken"]);
  });

  it("compares unequal run counts by rate, not by count", () => {
    const records = [...grid("long", 10, 10, (p, r) => p === 1 && r <= 2), ...grid("short", 10, 1, (p) => p === 1)];
    const ranked = rankModels([scoreModel("short", records), scoreModel("long", records)]);
    expect(ranked[0]?.model).toBe("long"); // 2/100 unclean beats 1/10
  });
});

describe("m2Acceptance", () => {
  it("passes when every prompt is clean at least 9 times in 10", () => {
    expect(m2Acceptance(scoreModel("a", grid("a", 10, 10, (_p, r) => r === 10))).passed).toBe(true);
  });

  it("fails a prompt at 8 of 10 and names it", () => {
    const r = m2Acceptance(scoreModel("a", grid("a", 10, 10, (p, run) => p === 4 && run > 8)));
    expect(r).toEqual({ passed: false, reason: "below 9/10 on prompt 4 (8/10)" });
  });

  it("refuses to judge a screening run with too few runs or prompts", () => {
    expect(m2Acceptance(scoreModel("a", grid("a", 10, 3))).reason).toContain("fewer than 10 runs");
    expect(m2Acceptance(scoreModel("a", grid("a", 5, 10))).reason).toContain("only 5 of 10 prompts");
  });
});

describe("renderMarkdown", () => {
  it("renders one ranked row per model and the causes", () => {
    const records = [...grid("a", 10, 10), ...grid("b", 10, 10, (p, r) => p === 1 && r <= 3)];
    const md = renderMarkdown([scoreModel("b", records), scoreModel("a", records)], { date: "2026-12-12", runsPerPrompt: 10, prompts: 10 });
    const rows = md.split("\n").filter((l) => l.startsWith("| 1 ") || l.startsWith("| 2 "));
    expect(rows[0]).toContain("`a`");
    expect(rows[0]).toContain("| pass |");
    expect(rows[1]).toContain("no: below 9/10 on prompt 1 (7/10)");
    expect(md).toContain("- `b`: type-mismatch 3");
  });
});
