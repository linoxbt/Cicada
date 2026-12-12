// The four tool contracts of the demo (SPEC §14, A3): names, descriptions, Zod input and output
// schemas, and the ToolSpec list the system prompt is built with. This module imports only Zod,
// so the server, the sender and the receiver can use it without loading any React component.
// Implementations live in apps/server/src/tools.ts.

import type { ToolSpec } from "@openuidev/lang-core";
import { z } from "zod/v4";

export const NEEDS = ["food", "water", "med", "shelter"] as const;
export const HOUSEHOLD_SIZES = ["1", "3", "5"] as const;

export const Need = z.enum(NEEDS);
export type Need = z.infer<typeof Need>;

export const Clinic = z.object({ name: z.string(), km: z.number(), open: z.boolean() });
export type Clinic = z.infer<typeof Clinic>;

interface ToolContract<I extends z.ZodType, O extends z.ZodType> {
  description: string;
  input: I;
  output: O;
  annotations: NonNullable<ToolSpec["annotations"]>;
}

const contract = <I extends z.ZodType, O extends z.ZodType>(c: ToolContract<I, O>) => c;

export const toolContracts = {
  register_household: contract({
    description: "Register a flood-affected household. Returns an id and ration packs allocated.",
    input: z.object({
      name: z.string().min(2),
      phone: z.string().optional(),
      size: z.enum(HOUSEHOLD_SIZES),
      need: Need,
    }),
    output: z.object({ id: z.string(), packs: z.number() }),
    annotations: { destructiveHint: false },
  }),
  list_clinics: contract({
    description: "Nearest open clinics or aid points for a need, closest first, max 3.",
    input: z.object({ need: Need.optional() }),
    output: z.object({ rows: z.array(Clinic) }),
    annotations: { readOnlyHint: true },
  }),
  relief_stock: contract({
    description: "Current relief stock at the ward depot.",
    input: z.object({}),
    output: z.object({ rows: z.array(z.object({ item: z.string(), qty: z.number() })) }),
    annotations: { readOnlyHint: true },
  }),
  registrations_summary: contract({
    description: "Count of registered households by urgent need, for today.",
    input: z.object({}),
    output: z.object({ rows: z.array(z.object({ need: z.string(), count: z.number() })) }),
    annotations: { readOnlyHint: true },
  }),
};

export type ToolName = keyof typeof toolContracts;
export type ToolInput<N extends ToolName> = z.infer<(typeof toolContracts)[N]["input"]>;
export type ToolOutput<N extends ToolName> = z.infer<(typeof toolContracts)[N]["output"]>;

export const TOOL_NAMES = Object.keys(toolContracts) as ToolName[];

/** Tools that only read (readOnlyHint): the phone caches and debounces them (SPEC §13). */
export const READ_ONLY_TOOLS: ReadonlySet<ToolName> = new Set(TOOL_NAMES.filter((n) => toolContracts[n].annotations.readOnlyHint === true));

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(toolContracts, name);
}

/** Rows a tool result may carry back to the phone (SPEC §13). */
export const RESULT_MAX_ROWS = 5;

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Walks a value along its schema: keeps declared fields, cuts arrays, rounds numbers. */
function trimBySchema(schema: z.ZodType, value: unknown): unknown {
  if (typeof value === "number") return Number.isFinite(value) ? round1(value) : value;
  if (schema instanceof z.ZodArray && Array.isArray(value)) {
    return value.slice(0, RESULT_MAX_ROWS).map((v) => trimBySchema(schema.element as z.ZodType, v));
  }
  if (schema instanceof z.ZodObject && value && typeof value === "object" && !Array.isArray(value)) {
    const shape = schema.shape as Record<string, z.ZodType>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (Object.hasOwn(shape, k)) out[k] = trimBySchema(shape[k]!, v);
    }
    return out;
  }
  return value;
}

/**
 * What the laptop sends back for a tool call (SPEC §13): at most RESULT_MAX_ROWS rows, numbers
 * rounded to one decimal, and only the fields of the tool's output schema. That schema is the
 * per-tool field list: it is all a program can read, because the system prompt describes
 * results with it. Unknown tools pass through unchanged.
 */
export function trimToolResult(name: string, data: unknown): unknown {
  return isToolName(name) ? trimBySchema(toolContracts[name].output, data) : data;
}

/**
 * The tools as `ToolSpec`s for `generateSystemPrompt` (A3). Input schemas describe what callers
 * may send (`io: "input"`, so optional fields stay optional); output schemas describe results.
 */
export const TOOL_SPECS: ToolSpec[] = TOOL_NAMES.map((name) => {
  const c = toolContracts[name];
  return {
    name,
    description: c.description,
    inputSchema: z.toJSONSchema(c.input, { io: "input" }) as Record<string, unknown>,
    outputSchema: z.toJSONSchema(c.output) as Record<string, unknown>,
    annotations: c.annotations,
  };
});
