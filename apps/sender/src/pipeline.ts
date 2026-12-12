// The sender's statement pipeline (SPEC §10 steps 1-3, §8 correction loop): model text in,
// validated and minified statements out to the link as they complete, so the first frames
// leave while the model is still writing. A statement with errors gets one /api/fix attempt;
// if the fix still fails it is dropped and logged. END waits for pending fixes.

import type { OutboundMessage, OutStatement } from "@cicada/link";
import { minify, StatementSplitter, type Statement } from "@cicada/protocol";
import { candidateProgram, type StatementError, statementErrors } from "./validate";

export type StatementState = "queued" | "fixing" | "dropped";

export interface PipelineEvents {
  /** A statement entered the send queue (possibly after a fix). */
  queued?: (s: OutStatement, fixed: boolean) => void;
  fixing?: (name: string, errors: StatementError[]) => void;
  dropped?: (name: string, errors: StatementError[]) => void;
}

export interface PipelineDeps {
  /** Opens the outbound message; called on the first accepted statement. */
  open: () => OutboundMessage;
  /** One correction attempt: the corrected line or lines, or "" for none. */
  fix: (statement: string, errors: StatementError[]) => Promise<string>;
  events?: PipelineEvents;
}

export class TurnPipeline {
  private readonly splitter = new StatementSplitter();
  private readonly accepted: string[] = [];
  private readonly fixes: Promise<void>[] = [];
  private message: OutboundMessage | null = null;
  readonly sent: OutStatement[] = [];
  readonly dropped: string[] = [];

  constructor(
    private readonly base: string,
    readonly patch: boolean,
    private readonly deps: PipelineDeps,
  ) {}

  /** Feeds model text as it streams in. */
  push(delta: string): void {
    for (const s of this.splitter.push(delta)) this.accept(s);
  }

  /** The model finished: flush, wait for fixes, send END. Resolves when END has been sent (or nothing was). */
  async end(): Promise<{ msgId: number | null; sent: OutStatement[]; dropped: string[] }> {
    for (const s of this.splitter.end()) this.accept(s);
    await Promise.all(this.fixes);
    if (!this.message) return { msgId: null, sent: this.sent, dropped: this.dropped };
    await this.message.end();
    return { msgId: this.message.msgId, sent: this.sent, dropped: this.dropped };
  }

  private errorsOf(s: Statement): StatementError[] {
    return statementErrors(candidateProgram(this.base, [...this.accepted, s.text], this.patch), s.name, s.text);
  }

  private accept(s: Statement): void {
    const errors = this.errorsOf(s);
    if (errors.length === 0) {
      this.enqueue(s, false);
      return;
    }
    this.deps.events?.fixing?.(s.name, errors);
    this.fixes.push(this.correct(s, errors));
  }

  private async correct(s: Statement, errors: StatementError[]): Promise<void> {
    let text = "";
    try {
      text = await this.deps.fix(s.text, errors);
    } catch {
      text = "";
    }
    const splitter = new StatementSplitter();
    const fixed = [...splitter.push(text + "\n"), ...splitter.end()];
    if (fixed.length === 0) {
      this.drop(s.name, errors);
      return;
    }
    for (const f of fixed) {
      const again = this.errorsOf(f);
      if (again.length === 0) this.enqueue(f, true);
      else this.drop(f.name, again);
    }
  }

  private enqueue(s: Statement, fixed: boolean): void {
    this.accepted.push(s.text);
    const out: OutStatement = { name: s.name, text: minify(s.text) };
    this.message ??= this.deps.open();
    this.message.push(out);
    this.sent.push(out);
    this.deps.events?.queued?.(out, fixed);
  }

  private drop(name: string, errors: StatementError[]): void {
    this.dropped.push(name);
    this.deps.events?.dropped?.(name, errors);
  }
}
