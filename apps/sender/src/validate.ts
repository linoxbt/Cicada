// Statement validation on the sender (SPEC §10 step 2): parse the program so far plus the new
// statement and keep only the errors that belong to it. Warnings and forward references
// (names not yet defined) are fine; real errors go to the correction loop.

import spec from "@cicada/library/spec" with { type: "json" };
import { TOOL_NAMES } from "@cicada/library/tools";
import { references } from "@cicada/protocol";
import { type LibrarySpec, createParser, mergeStatements } from "@openuidev/lang-core";

const librarySpec = spec as LibrarySpec;
if (!librarySpec.schema) throw new Error("generated spec has no JSON Schema: run `pnpm gen`");
const parser = createParser(librarySpec.schema, librarySpec.root);
const knownTools: ReadonlySet<string> = new Set(TOOL_NAMES);

export interface StatementError {
  code: string;
  message: string;
  statementId: string;
  path?: string;
  component?: string;
}

/**
 * Errors of statement `name` in `program` (the base merged with this message's statements so
 * far, the new one included). An unknown tool name is an error too: the call would fail on the
 * phone with nothing to show.
 */
export function statementErrors(program: string, name: string, text?: string): StatementError[] {
  const r = parser.parse(program);
  // A required prop that points at a statement not defined yet evaluates to null for now; that
  // is a forward reference, not an error (SPEC §10 step 2).
  const unresolved = new Set(r.meta.unresolved);
  const refs = text === undefined ? new Set<string>() : references(text);
  const forwardRef = [...refs].some((n) => unresolved.has(n));
  const out: StatementError[] = r.meta.errors
    .filter((e) => e.statementId === name && e.severity !== "warning")
    .filter((e) => !(forwardRef && e.code === "null-required"))
    .map((e) => ({ code: e.code, message: e.message, statementId: name, path: e.path, component: e.component }));
  for (const s of [...r.queryStatements, ...r.mutationStatements]) {
    if (s.statementId !== name) continue;
    const tool = s.toolAST && s.toolAST.k === "Str" ? s.toolAST.v : null;
    if (tool === null) out.push({ code: "dynamic-tool-name", message: "tool name must be a string literal", statementId: name });
    else if (!knownTools.has(tool)) out.push({ code: "unknown-tool", message: `unknown tool "${tool}"; tools: ${TOOL_NAMES.join(", ")}`, statementId: name });
  }
  return out;
}

/** The program a statement is checked against: the base plus accepted statements plus the new one. */
export function candidateProgram(base: string, accepted: readonly string[], patch: boolean): string {
  const partial = accepted.join("\n");
  return patch ? mergeStatements(base, partial) : partial;
}

/** The program's declared state values (`$sz = "1"`), keyed by name with the `$`. */
export function stateDefaults(program: string): Record<string, unknown> {
  return program ? parser.parse(program).stateDeclarations : {};
}
