// Return-path JSON samples for the dictionary (SPEC §10 step 2, A8): ACTION {t,m,c,f},
// RPC_CALL {n,a} and RPC_RESULT {ok,d} or {ok,e}.
//
// Until the loopback transport exists (Phase 3), the samples come from the corpus programs
// themselves: every Query/Mutation and every @ToAssistant in a program is evaluated with
// sample form values, the calls run against the real tool implementations, and results are
// trimmed as SPEC §13 says. Phase 6 re-records them from real flows. The output is fully
// deterministic, so rebuilding the dictionary gives the same bytes.

import { DemoStore } from "@cicada/server/store";
import { parseProgram } from "@cicada/server/validate";
import { runTool } from "@cicada/server/tools";
import { splitStatements } from "@cicada/protocol";
import { type ASTNode, evaluate, mergeStatements, parseExpression, tokenize, walkAST } from "@openuidev/lang-core";
import { rng } from "../audio-sim/dsp";
import type { JsonKind } from "./files";

export interface ProgramSource {
  id: string;
  program: string;
  base?: string;
}

interface Field {
  name: string;
  stateVar: string | null;
  /** SelectItem values, for a Select. */
  options: string[];
}

interface Site {
  kind: "call" | "action";
  /** For a call: the tool name AST. For an action: the ToAssistant AST. */
  node: ASTNode;
  args: ASTNode | null;
}

const NAMES = ["Amina Bello", "Chidi Okafor", "Grace Mensah", "Tunde Adeyemi", "Fatima Yusuf", "Joseph Danjuma"];
const PHONES = ["08031234567", "08129876543", "07065550123", "09012348765"];
const TEXTS = ["Near the market", "Roof partly gone", "Bridge on Ferry Road", "Two elderly, one infant", "Ward 4", "Needs insulin"];

function rhsAst(text: string): ASTNode | null {
  const eq = text.indexOf("=");
  if (eq < 0) return null;
  try {
    return parseExpression(tokenize(text.slice(eq + 1)));
  } catch {
    return null;
  }
}

const str = (n: ASTNode | undefined): string | null => (n && n.k === "Str" ? n.v : null);
const stateRef = (n: ASTNode | undefined): string | null => (n && n.k === "StateRef" ? n.n : null);

function scan(program: string): { fields: Field[]; actions: Site[] } {
  const fields: Field[] = [];
  const actions: Site[] = [];
  for (const s of splitStatements(program)) {
    const ast = rhsAst(s.text);
    if (!ast) continue;
    walkAST(ast, (n) => {
      if (n.k !== "Comp") return;
      if (n.name === "ToAssistant") actions.push({ kind: "action", node: n, args: n.args[1] ?? null });
      if (n.name === "Input" || n.name === "Select") {
        const name = str(n.args[0]);
        if (!name) return;
        const options: string[] = [];
        if (n.name === "Select" && n.args[1]?.k === "Arr") {
          for (const el of n.args[1].els) if (el.k === "Comp" && el.name === "SelectItem") options.push(str(el.args[0]) ?? "");
        }
        fields.push({ name, stateVar: stateRef(n.args[4]), options: options.filter(Boolean) });
      }
    });
  }
  return { fields, actions };
}

/** Sample values for every $variable: a different plausible form fill per variant. */
function fillState(defaults: Record<string, unknown>, fields: Field[], variant: number, seed: number): Record<string, unknown> {
  const r = rng(seed + variant * 7919);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const state: Record<string, unknown> = { ...defaults };
  for (const f of fields) {
    if (!f.stateVar) continue;
    const key = `${f.stateVar} ${f.name}`.toLowerCase();
    if (f.options.length > 0) state[f.stateVar] = pick(f.options);
    else if (/name|nm\b/.test(key)) state[f.stateVar] = pick(NAMES);
    else if (/phone|ph\b|tel/.test(key)) state[f.stateVar] = pick(PHONES);
    else if (typeof defaults[f.stateVar] === "string" && /^\d+$/.test(defaults[f.stateVar] as string)) state[f.stateVar] = String(1 + Math.floor(r() * 9));
    else state[f.stateVar] = pick(TEXTS);
  }
  return state;
}

/** RPC_RESULT trimming (SPEC §13): at most 5 rows per array, numbers rounded to 1 decimal. */
export function trimResult(v: unknown): unknown {
  if (typeof v === "number") return Math.round(v * 10) / 10;
  if (Array.isArray(v)) return v.slice(0, 5).map(trimResult);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trimResult(x)]));
  return v;
}

const isEmpty = (v: unknown) => v === null || v === undefined || (typeof v === "object" && Object.keys(v as object).length === 0);

export function buildJsonCorpus(sources: readonly ProgramSource[], perKind = 20, seed = 20261212): Record<JsonKind, unknown[]> {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const store = new DemoStore(() => new Date("2026-12-18T10:00:00Z"));
  const out: Record<JsonKind, unknown[]> = { action: [], rpc_call: [], rpc_result: [] };
  const prepared = sources.map((s) => {
    const base = s.base === undefined ? undefined : byId.get(s.base);
    const full = base ? mergeStatements(base.program, s.program) : s.program;
    const r = parseProgram(full);
    const calls: Site[] = [...r.queryStatements, ...r.mutationStatements]
      .filter((q) => q.toolAST !== null)
      .map((q) => ({ kind: "call", node: q.toolAST!, args: q.argsAST }));
    return { defaults: r.stateDeclarations, calls, ...scan(full) };
  });
  const sites = prepared.reduce((n, p) => n + p.calls.length + p.actions.length, 0);
  if (sites === 0) throw new Error("no Query, Mutation or @ToAssistant in the corpus");
  const full = () => out.action.length >= perKind && out.rpc_call.length >= perKind;
  for (let variant = 0; !full() && variant < 1000; variant++) {
    for (const p of prepared) {
      const state = fillState(p.defaults, p.fields, variant, seed);
      const ctx = { getState: (n: string) => state[n] ?? null, resolveRef: () => null };
      if (out.rpc_call.length < perKind) {
        for (const c of p.calls) {
          const n = evaluate(c.node, ctx);
          if (typeof n !== "string") continue;
          const a = c.args ? evaluate(c.args, ctx) : {};
          out.rpc_call.push({ n, a: a ?? {} });
          const res = runTool(n, a ?? {}, store);
          out.rpc_result.push(res.ok ? { ok: true, d: trimResult(res.result) } : { ok: false, e: res.error.message });
        }
      }
      if (out.action.length < perKind) {
        for (const a of p.actions) {
          const m = str((a.node as Extract<ASTNode, { k: "Comp" }>).args[0]);
          if (m === null) continue;
          const c = a.args ? evaluate(a.args, ctx) : null;
          const f: Record<string, unknown> = {};
          for (const fld of p.fields) {
            if (fld.stateVar && state[fld.stateVar] !== p.defaults[fld.stateVar]) f[fld.name] = state[fld.stateVar];
          }
          out.action.push({ t: "c", m, ...(isEmpty(c) ? {} : { c }), ...(isEmpty(f) ? {} : { f }) });
        }
      }
    }
  }
  return out;
}
