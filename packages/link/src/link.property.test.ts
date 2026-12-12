// M7 (SPEC §16 property tests): for the corpus programs, at 0%, 10%, 30% and 50% loss with
// random reordering and 10% duplication:
// - after at most 3 NACK rounds the receiver's program equals the sender's (by program hash),
// - no exceptions, no statement rendered twice,
// - at 50% loss, how many need all 3 rounds is recorded (docs/BENCHMARKS.md via bench:link).
// The full-recovery bars per loss rate are the ones set in docs/PHASES.md for Gate B.

import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { demoSequence, fullyRecovered, runTrial, type TrialResult } from "./trial";

const corpus = (name: string) => readFileSync(new URL(`../../../corpus/programs/${name}.oui`, import.meta.url), "utf8");
const SEQUENCE = demoSequence(corpus("spec-first-screen"), [corpus("spec-clinics-patch"), corpus("spec-children-patch")]);

const CASES = [
  { loss: 0, runs: 10, minRecovered: 1 },
  { loss: 0.1, runs: 25, minRecovered: 1 },
  { loss: 0.3, runs: 40, minRecovered: 0.95 },
  { loss: 0.5, runs: 25, minRecovered: 0 },
];

describe.each(CASES)("link at $loss loss", ({ loss, runs, minRecovered }) => {
  it(`never breaks, never renders twice, and recovers at least ${minRecovered * 100}% of runs`, async () => {
    const results: TrialResult[] = [];
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 2 ** 31 - 1 }), async (seed) => {
        const r = await runTrial(seed, loss, SEQUENCE);
        results.push(r);
        expect(r.errors, `seed ${seed}`).toEqual([]);
        expect(r.maxRenders, `seed ${seed}`).toBeLessThanOrEqual(1);
        for (const m of r.messages) {
          expect(m.rounds, `seed ${seed}`).toBeLessThanOrEqual(3);
          // Whenever a message completes without gaps, it is exact and its hash checks out.
          if (m.missing && m.missing.length === 0) {
            expect(m.exact, `seed ${seed}`).toBe(true);
            expect(m.verified, `seed ${seed}`).toBe(true);
          }
        }
      }),
      { numRuns: runs, seed: 20261212 + Math.round(loss * 100) },
    );
    const recovered = results.filter(fullyRecovered).length / results.length;
    const allRounds = results.flatMap((r) => r.messages.map((m) => m.rounds));
    console.log(
      `loss ${loss * 100}%: ${(recovered * 100).toFixed(0)}% of ${results.length} runs fully recovered; ` +
        `messages needing 3 rounds: ${allRounds.filter((n) => n === 3).length}/${allRounds.length}`,
    );
    expect(recovered).toBeGreaterThanOrEqual(minRecovered);
  }, 600_000);
});
