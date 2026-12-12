// Tool implementations (SPEC §14). Arguments come from model-written programs running on a
// remote device, so every call is validated against the contract's Zod input schema, and every
// result against its output schema before it leaves the server.
// Deduplication by RPC call key (SPEC §13) is the CallCache in app.ts: a repeated call returns
// the first result and never runs the tool twice.

import { isToolName, toolContracts, type ToolInput, type ToolName, type ToolOutput } from "@cicada/library/tools";
import { STOCK, type DemoStore } from "./store";

type Implementations = { [N in ToolName]: (input: ToolInput<N>, store: DemoStore) => ToolOutput<N> };

const implementations: Implementations = {
  register_household: (a, store) => {
    const r = store.register({ name: a.name, size: a.size, need: a.need, ...(a.phone === undefined ? {} : { phone: a.phone }) });
    return { id: r.id, packs: r.packs };
  },
  list_clinics: (a, store) => ({ rows: store.nearest(a.need) }),
  relief_stock: () => ({ rows: STOCK.map((s) => ({ ...s })) }),
  registrations_summary: (_a, store) => ({ rows: store.summarize() }),
};

export type ToolErrorCode = "tool-not-found" | "invalid-args" | "tool-error";

export type ToolCallResult =
  | { ok: true; tool: ToolName; result: unknown }
  | { ok: false; tool: string; error: { code: ToolErrorCode; message: string } };

/** Runs one tool call. Never throws: failures come back as `{ ok: false, error }`. */
export function runTool(name: string, args: unknown, store: DemoStore): ToolCallResult {
  if (!isToolName(name)) {
    return { ok: false, tool: name, error: { code: "tool-not-found", message: `Unknown tool "${name}"` } };
  }
  const contract = toolContracts[name];
  const input = contract.input.safeParse(args ?? {});
  if (!input.success) {
    const message = input.error.issues.map((i) => `${i.path.join(".") || "(args)"}: ${i.message}`).join("; ");
    return { ok: false, tool: name, error: { code: "invalid-args", message } };
  }
  try {
    const run = implementations[name] as (input: unknown, store: DemoStore) => unknown;
    const result = contract.output.parse(run(input.data, store));
    return { ok: true, tool: name, result };
  } catch (err) {
    return { ok: false, tool: name, error: { code: "tool-error", message: err instanceof Error ? err.message : String(err) } };
  }
}
