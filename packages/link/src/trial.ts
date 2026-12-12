// One simulated delivery trial: the demo sequence (first screen, then two patches) over the
// loopback channel at a given loss rate, with reordering and duplication. Used by the M7
// property tests and by `pnpm bench:link`, which reports the same numbers at scale.

import { createHarness, statementsOf } from "./harness";
import { applyMessage } from "./program";
import type { OutStatement } from "./sender";

export interface TrialMessage {
  patch: boolean;
  statements: OutStatement[];
}

export interface TrialResult {
  seed: number;
  loss: number;
  messages: Array<{
    /** Statements that never arrived; null when END never arrived either. */
    missing: number[] | null;
    rounds: number;
    /** Simulated time from send to the receiver's completion. */
    ms: number;
    /** The receiver's program equals what the sender intended, built from the receiver's own previous base. */
    exact: boolean;
    /** The program hash check passed (only run for gap-free messages). */
    verified: boolean | null;
  }>;
  /** Highest number of times one (msgId, seq) was handed to the renderer. */
  maxRenders: number;
  /** Listener or engine errors that would have reached the console. */
  errors: string[];
  /** Simulated time the whole trial took. */
  ms: number;
}

export function demoSequence(first: string, patches: string[]): TrialMessage[] {
  return [{ patch: false, statements: statementsOf(first) }, ...patches.map((p) => ({ patch: true, statements: statementsOf(p) }))];
}

export async function runTrial(seed: number, loss: number, sequence: TrialMessage[], opts: { reorder?: number; duplicate?: number; mtu?: number } = {}): Promise<TrialResult> {
  const h = createHarness({ seed, mtu: opts.mtu ?? 120, impairment: { loss, reorder: opts.reorder ?? 0.2, duplicate: opts.duplicate ?? 0.1 } });
  const errors: string[] = [];
  const order = new Map<number, string[]>();
  const verified = new Map<number, boolean>();
  h.sender.events.on("statementSent", (e) => {
    const list = order.get(e.msgId) ?? [];
    list[e.seq] = e.name;
    order.set(e.msgId, list);
  });
  h.receiver.events.on("verified", (e) => verified.set(e.msgId, e.ok));
  h.sender.events.on("statementDropped", (e) => errors.push(`dropped ${e.name}: ${e.reason}`));
  for (const side of [h.sender, h.receiver] as const) {
    side.events.on("error", (e) => {
      // Remote errors and failed sends are reported by the other checks; record the rest.
      if (e.source === "local" && !e.text.startsWith("send failed")) errors.push(e.text);
    });
  }
  const origError = console.error;
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
  const start = h.clock.now();
  const messages: TrialResult["messages"] = [];
  try {
    await h.start();
    for (const msg of sequence) {
      const before = h.program.base;
      const t0 = h.clock.now();
      const c = await h.deliver(msg.statements, msg.patch);
      if (!c) {
        messages.push({ missing: null, rounds: -1, ms: h.clock.now() - t0, exact: false, verified: null });
        continue;
      }
      const names = order.get(c.msgId) ?? [];
      const texts = names.map((n) => msg.statements.find((s) => s.name === n)!.text);
      const exact = h.program.base === applyMessage(before, texts, msg.patch);
      messages.push({ missing: c.missing, rounds: c.rounds, ms: c.at - t0, exact, verified: verified.get(c.msgId) ?? null });
    }
  } catch (err) {
    errors.push(`threw: ${err instanceof Error ? err.stack : String(err)}`);
  } finally {
    console.error = origError;
    h.stop();
  }
  return { seed, loss, messages, maxRenders: Math.max(0, ...h.statementCounts.values()), errors, ms: h.clock.now() - start };
}

/** A trial delivered everything: every message complete, gap-free and exact. */
export function fullyRecovered(r: TrialResult): boolean {
  return r.messages.every((m) => m.missing !== null && m.missing.length === 0 && m.exact);
}
