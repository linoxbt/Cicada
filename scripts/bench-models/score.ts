// Scoring for the model benchmark (SPEC §5 "Model", §16 M2). Pure functions over the recorded
// runs, so the ranking and the acceptance rule are unit-tested without a network.
//
// Ranking (SPEC §5): fewest programs with parser errors, then fewest output tokens.
// "Clean" is stricter than the spec's "zero non-warning errors" in one way: a program that calls
// a tool that doesn't exist is also unclean, because it would fail at runtime (tool-not-found).
// Acceptance (M2): every prompt clean at least 9 times out of 10.
// Brevity (SPEC §19): every benchmark prompt is a first turn, so a program over
// BREVITY_LIMIT statements (not counting $variable declarations) breaks the prompt's 12-statement rule. It is counted, not
// failed: the table shows it so a model that ignores the rule loses on screen time.

/** The prompt rule's cap for a first screen (packages/library promptOptions). */
export const BREVITY_LIMIT = 12;

export interface BenchRecord {
  model: string;
  promptId: number; // 1-based, as numbered in SPEC §14
  run: number;
  /** False when the call itself failed (timeout, rate limit, bad model id). */
  callOk: boolean;
  callError?: string;
  raw: string;
  program: string;
  clean: boolean;
  errorCodes: string[];
  unknownTools: string[];
  unresolved: string[];
  statementCount: number;
  chars: number;
  tokensIn: number | null;
  tokensOut: number | null;
  ms: number;
  firstTokenMs: number | null;
}

export interface PromptScore {
  promptId: number;
  runs: number;
  clean: number;
}

export interface ModelScore {
  model: string;
  runs: number;
  callFailures: number;
  clean: number;
  unclean: number;
  /** Mean output tokens over runs that reported usage; null if none did. */
  meanTokensOut: number | null;
  meanChars: number;
  meanMs: number;
  meanStatements: number;
  /** Successful calls whose program has more than BREVITY_LIMIT statements. */
  overLong: number;
  perPrompt: PromptScore[];
  /** Fewest clean runs on any one prompt, as a fraction. */
  worstPromptRate: number;
  errorCodeCounts: Record<string, number>;
}

const mean = (xs: readonly number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

export function scoreModel(model: string, records: readonly BenchRecord[]): ModelScore {
  const mine = records.filter((r) => r.model === model);
  const tokens = mine.map((r) => r.tokensOut).filter((t): t is number => t !== null);
  const promptIds = [...new Set(mine.map((r) => r.promptId))].sort((a, b) => a - b);
  const perPrompt = promptIds.map((promptId) => {
    const runs = mine.filter((r) => r.promptId === promptId);
    return { promptId, runs: runs.length, clean: runs.filter((r) => r.clean).length };
  });
  const errorCodeCounts: Record<string, number> = {};
  for (const r of mine) {
    for (const code of r.errorCodes) errorCodeCounts[code] = (errorCodeCounts[code] ?? 0) + 1;
    if (r.unknownTools.length) errorCodeCounts["unknown-tool"] = (errorCodeCounts["unknown-tool"] ?? 0) + 1;
    if (!r.callOk) errorCodeCounts["call-failed"] = (errorCodeCounts["call-failed"] ?? 0) + 1;
  }
  const clean = mine.filter((r) => r.clean).length;
  return {
    model,
    runs: mine.length,
    callFailures: mine.filter((r) => !r.callOk).length,
    clean,
    unclean: mine.length - clean,
    meanTokensOut: tokens.length ? mean(tokens) : null,
    meanChars: mean(mine.map((r) => r.chars)),
    meanMs: mean(mine.filter((r) => r.callOk).map((r) => r.ms)),
    meanStatements: mean(mine.filter((r) => r.callOk).map((r) => r.statementCount)),
    overLong: mine.filter((r) => r.callOk && r.statementCount > BREVITY_LIMIT).length,
    perPrompt,
    worstPromptRate: perPrompt.length ? Math.min(...perPrompt.map((p) => p.clean / p.runs)) : 0,
    errorCodeCounts,
  };
}

/** Best first: fewest unclean runs (as a rate, so unequal run counts compare fairly), then fewest output tokens. */
export function rankModels(scores: readonly ModelScore[]): ModelScore[] {
  const size = (s: ModelScore) => s.meanTokensOut ?? s.meanChars / 4;
  return [...scores].sort((a, b) => a.unclean / a.runs - b.unclean / b.runs || size(a) - size(b) || a.model.localeCompare(b.model));
}

export interface Acceptance {
  passed: boolean;
  reason: string;
}

/** M2: each of the 10 prompts parses clean at least 9 times out of 10. Needs 10 runs per prompt. */
export function m2Acceptance(score: ModelScore, promptCount = 10, runsNeeded = 10, minClean = 9): Acceptance {
  if (score.perPrompt.length < promptCount) return { passed: false, reason: `only ${score.perPrompt.length} of ${promptCount} prompts were run` };
  const short = score.perPrompt.filter((p) => p.runs < runsNeeded);
  if (short.length) return { passed: false, reason: `prompts ${short.map((p) => p.promptId).join(", ")} have fewer than ${runsNeeded} runs` };
  const failing = score.perPrompt.filter((p) => (p.clean / p.runs) * runsNeeded < minClean);
  if (failing.length) {
    return { passed: false, reason: `below ${minClean}/${runsNeeded} on prompt ${failing.map((p) => `${p.promptId} (${p.clean}/${p.runs})`).join(", ")}` };
  }
  return { passed: true, reason: `every prompt at least ${minClean}/${runsNeeded}` };
}

const fmt = (n: number | null, digits = 0) => (n === null ? "–" : n.toFixed(digits));

/** The summary tables for docs/BENCHMARKS.md. */
export function renderMarkdown(scores: readonly ModelScore[], meta: { date: string; runsPerPrompt: number; prompts: number }): string {
  const ranked = rankModels(scores);
  const lines = [
    `Run ${meta.date}: ${meta.prompts} prompts × ${meta.runsPerPrompt} runs per model, temperature 0.2, first-turn prompt with tools.`,
    "",
    "| rank | model | clean | call failures | worst prompt | mean tokens out | mean chars | mean statements | over 12 | mean ms | M2 |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  ranked.forEach((s, i) => {
    const m2 = m2Acceptance(s); // always judged against all 10 prompts × 10 runs
    lines.push(
      `| ${i + 1} | \`${s.model}\` | ${s.clean}/${s.runs} | ${s.callFailures} | ${(s.worstPromptRate * 100).toFixed(0)}% | ${fmt(s.meanTokensOut)} | ${fmt(s.meanChars)} | ${fmt(s.meanStatements, 1)} | ${s.overLong} | ${fmt(s.meanMs)} | ${m2.passed ? "pass" : `no: ${m2.reason}`} |`,
    );
  });
  lines.push("", "Unclean runs by cause:", "");
  for (const s of ranked) {
    const causes = Object.entries(s.errorCodeCounts).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`);
    lines.push(`- \`${s.model}\`: ${causes.length ? causes.join(", ") : "none"}`);
  }
  return lines.join("\n");
}
