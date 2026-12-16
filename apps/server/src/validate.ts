// Program validation shared by the model benchmark (Phase 1) and, from Phase 3, the server's
// correction loop. React-free: parses against the JSON Schema in the generated spec.

import { TOOL_NAMES } from "@cicada/library/tools";
import { createParser, type ASTNode, type ParseResult, type ValidationError } from "@openuidev/lang-core";
import { librarySpec } from "./prompt";

if (!librarySpec.schema) throw new Error("generated spec has no JSON Schema: run `pnpm gen`");
const parser = createParser(librarySpec.schema, librarySpec.root);
const knownTools: ReadonlySet<string> = new Set(TOOL_NAMES);

export interface ProgramReport {
  statementCount: number;
  /** Statements other than `$variable` declarations: what the prompt's 12-statement rule counts. */
  screenStatementCount: number;
  /** Non-warning parser errors: the program (or part of it) does not render as written. */
  errors: ValidationError[];
  warnings: ValidationError[];
  unresolved: string[];
  orphaned: string[];
  /** Tool names used in Query()/Mutation() that are not one of the four tools. */
  unknownTools: string[];
  /** Query()/Mutation() whose tool name is not a plain string literal. */
  dynamicToolNames: string[];
  hasRoot: boolean;
  /** No errors, a root, and only known tools: what the benchmark counts as a clean program. */
  clean: boolean;
}

const literal = (node: ASTNode | null): string | null => (node && node.k === "Str" ? node.v : null);

export function parseProgram(program: string): ParseResult {
  return parser.parse(program);
}

export function checkProgram(program: string): ProgramReport {
  const r = parser.parse(program);
  const errors = r.meta.errors.filter((e) => e.severity !== "warning");
  const warnings = r.meta.errors.filter((e) => e.severity === "warning");
  const unknownTools: string[] = [];
  const dynamicToolNames: string[] = [];
  for (const s of [...r.queryStatements, ...r.mutationStatements]) {
    const name = literal(s.toolAST);
    if (name === null) dynamicToolNames.push(s.statementId);
    else if (!knownTools.has(name)) unknownTools.push(name);
  }
  const hasRoot = r.root !== null;
  return {
    statementCount: r.meta.statementCount,
    screenStatementCount: r.meta.statementCount - Object.keys(r.stateDeclarations ?? {}).length,
    errors,
    warnings,
    unresolved: r.meta.unresolved,
    orphaned: r.meta.orphaned,
    unknownTools,
    dynamicToolNames,
    hasRoot,
    clean: program.trim() !== "" && hasRoot && errors.length === 0 && unknownTools.length === 0 && dynamicToolNames.length === 0,
  };
}
