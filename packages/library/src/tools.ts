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

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(toolContracts, name);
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
