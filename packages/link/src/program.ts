// The receiver's program state (SPEC §12): the committed base program plus the message that is
// arriving. The display is always recomputed from the committed base, never incrementally, so
// statements can arrive in any order:
//   display = patch ? mergeStatements(base, partial) : partial

import { mergeStatements } from "@openuidev/lang-core";

interface Arriving {
  msgId: number;
  patch: boolean;
  statements: Map<number, string>;
}

export class ReceiverProgram {
  private committed: string;
  private arriving: Arriving | null = null;

  constructor(base = "") {
    this.committed = base;
  }

  /** The last committed program. */
  get base(): string {
    return this.committed;
  }

  /** True while a message is arriving. */
  get streaming(): boolean {
    return this.arriving !== null;
  }

  /** A statement arrived (once per msgId and seq; the link guarantees it). */
  statement(msgId: number, seq: number, text: string, patch: boolean): void {
    if (!this.arriving || this.arriving.msgId !== msgId) this.arriving = { msgId, patch, statements: new Map() };
    if (patch) this.arriving.patch = true;
    this.arriving.statements.set(seq, text);
  }

  /** The message finished, with or without gaps: what arrived becomes the new base. */
  complete(msgId: number): void {
    if (!this.arriving || this.arriving.msgId !== msgId) return;
    this.committed = this.display;
    this.arriving = null;
  }

  /** A new session from the sender: the program is dropped (SPEC §9, A5). */
  reset(): void {
    this.committed = "";
    this.arriving = null;
  }

  /** What the Renderer shows now. */
  get display(): string {
    const a = this.arriving;
    if (!a || a.statements.size === 0) return this.committed;
    const partial = [...a.statements.entries()]
      .sort(([x], [y]) => x - y)
      .map(([, s]) => s)
      .join("\n");
    return a.patch ? mergeStatements(this.committed, partial) : partial;
  }
}

/** What the sender expects the receiver to hold after a message: the same rule, applied once. */
export function applyMessage(base: string, statements: readonly string[], patch: boolean): string {
  const partial = statements.join("\n");
  return patch ? mergeStatements(base, partial) : partial;
}
