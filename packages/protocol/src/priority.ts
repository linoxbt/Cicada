// Send order (SPEC §10 "Send order"). The sender keeps a queue of statements that are ready
// to transmit and always sends the most urgent one next:
//
//   P0 root
//   P1 statements named directly in root, and $variable declarations
//   P2 other component statements
//   P3 Query and Mutation statements
//   P4 literal arrays, objects and scalars (data)
//
// Within a priority, emission order is kept. A statement is classified from its own
// right-hand side; the one thing it cannot know alone is whether root names it, so when
// root arrives the queue promotes the statements root names that are still waiting.

import { lex, significant } from "./lex";

export const Priority = { ROOT: 0, SKELETON: 1, COMPONENT: 2, DATA_CALL: 3, LITERAL: 4 } as const;
export type Priority = (typeof Priority)[keyof typeof Priority];

export interface Named {
  name: string;
  text: string;
}

function rhs(text: string): ReturnType<typeof significant> {
  const tokens = significant(lex(text));
  const eq = tokens.findIndex((t) => t.text === "=");
  return eq < 0 ? [] : tokens.slice(eq + 1);
}

/** Names a statement refers to: identifiers and $variables that are not calls or keywords. */
export function references(text: string): Set<string> {
  const tokens = rhs(text);
  const refs = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind !== "word" || t.text.startsWith("@")) continue;
    if (t.text === "true" || t.text === "false" || t.text === "null") continue;
    if (tokens[i + 1]?.text === "(") continue; // a component or function call
    if (tokens[i - 1]?.text === ".") continue; // a member access such as reg.status
    refs.add(t.text);
  }
  return refs;
}

/** Priority from the statement alone, given the names root refers to (empty before root). */
export function classify(s: Named, rootRefs: ReadonlySet<string> = new Set()): Priority {
  if (s.name === "root") return Priority.ROOT;
  if (s.name.startsWith("$") || rootRefs.has(s.name)) return Priority.SKELETON;
  const tokens = rhs(s.text);
  const first = tokens[0];
  if (!first) return Priority.LITERAL;
  if ((first.text === "Query" || first.text === "Mutation") && tokens[1]?.text === "(") return Priority.DATA_CALL;
  if (first.kind === "word" && tokens[1]?.text === "(") return Priority.COMPONENT;
  const literal = first.kind === "string" || first.kind === "number" || first.text === "[" || first.text === "{" ||
    first.text === "-" || first.text === "true" || first.text === "false" || first.text === "null";
  // A literal followed by an operator is an expression (`"a" + $b`), which renders like a component.
  if (literal && (tokens.length === 1 || first.text === "[" || first.text === "{" || first.text === "-")) return Priority.LITERAL;
  return Priority.COMPONENT;
}

/** Statements waiting to be sent, served most urgent first. */
export class SendQueue<T extends Named> {
  private items: Array<{ item: T; priority: Priority; order: number }> = [];
  private rootRefs = new Set<string>();
  private counter = 0;

  get size(): number {
    return this.items.length;
  }

  push(item: T): void {
    if (item.name === "root") {
      this.rootRefs = references(item.text);
      for (const e of this.items) if (e.priority > Priority.SKELETON && this.rootRefs.has(e.item.name)) e.priority = Priority.SKELETON;
    }
    this.items.push({ item, priority: classify(item, this.rootRefs), order: this.counter++ });
  }

  /** Removes and returns the most urgent statement, or undefined when empty. */
  shift(): T | undefined {
    if (this.items.length === 0) return undefined;
    let best = 0;
    for (let i = 1; i < this.items.length; i++) {
      const a = this.items[i]!;
      const b = this.items[best]!;
      if (a.priority < b.priority || (a.priority === b.priority && a.order < b.order)) best = i;
    }
    return this.items.splice(best, 1)[0]!.item;
  }

  /** Waiting statements in send order, without removing them (for the statement strip). */
  peekAll(): T[] {
    return [...this.items].sort((a, b) => a.priority - b.priority || a.order - b.order).map((e) => e.item);
  }
}
