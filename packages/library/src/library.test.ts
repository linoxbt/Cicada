import { readFileSync } from "node:fs";
import { createParser, generateSystemPrompt, mergeStatements, type LibrarySpec, type ParseResult } from "@openuidev/lang-core";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";
import { describe, expect, it } from "vitest";
import { EXAMPLE_FIRST_SCREEN, EXAMPLE_PATCH } from "./examples";
import { canonicalJson, libraryHash, LIBRARY_VERSION } from "./hash";
import { KEEP, library, promptOptions } from "./library";
import { turnPromptOptions } from "./promptOptions";
import { READ_ONLY_TOOLS, RESULT_MAX_ROWS, TOOL_NAMES, TOOL_SPECS, isToolName, toolContracts, trimToolResult } from "./tools";

const generated = (name: string) => readFileSync(new URL(`../generated/${name}`, import.meta.url), "utf8");
const spec = JSON.parse(generated("system-prompt.spec.json")) as LibrarySpec;
const parser = createParser(library.toJSONSchema(), library.root);

/** The children-under-five follow-up's reference shape (SPEC §14). */
const CHILDREN_PATCH = `$ch = "0"
fCh = FormControl("Children under 5", Input("ch", "0", "number", null, $ch))
frm = Form("reg", btns, [fNm, fPh, fSz, fCh, fNd])`;

function expectClean(result: ParseResult): void {
  expect(result.meta.errors, JSON.stringify(result.meta.errors, null, 1)).toEqual([]);
  expect(result.meta.unresolved).toEqual([]);
  expect(result.meta.orphaned).toEqual([]);
  expect(result.meta.incomplete).toBe(false);
  expect(result.root).not.toBeNull();
}

const reversed = (program: string) => program.split("\n").reverse().join("\n");

/**
 * What the receiver renders from a program: the tree and the state. mergeStatements appends new
 * statements in patch order, so the merged text depends on arrival order; this must not.
 */
const rendered = (program: string) => {
  const r = parser.parse(program);
  return { root: r.root, state: r.stateDeclarations, queries: r.queryStatements.length, mutations: r.mutationStatements.length };
};

describe("cicadaLibrary", () => {
  it("keeps exactly the 18 components the spec lists, all of which exist upstream", () => {
    for (const name of KEEP) expect(openuiLibrary.components, name).toHaveProperty(name);
    expect(Object.keys(library.components).sort()).toEqual([...KEEP].sort());
    expect(library.root).toBe("Stack");
  });

  it("is a different object from the full library, which stays untouched", () => {
    expect(Object.keys(openuiLibrary.components).length).toBeGreaterThan(KEEP.length);
  });
});

describe("prompt examples", () => {
  it("Example 1 parses with zero errors", () => {
    const r = parser.parse(EXAMPLE_FIRST_SCREEN);
    expectClean(r);
    expect(r.mutationStatements.map((m) => m.statementId)).toEqual(["reg"]);
    expect(Object.keys(r.stateDeclarations).sort()).toEqual(["$nd", "$nm", "$ph", "$sz"]);
  });

  it("Example 2 merged onto Example 1 parses with zero errors, and renders the same whatever the patch order", () => {
    const merged = mergeStatements(EXAMPLE_FIRST_SCREEN, EXAMPLE_PATCH);
    expectClean(parser.parse(merged));
    expect(merged).toMatch(/^root = Stack\(\[hdr, frm, ok, cl\]\)$/m); // the form stays (A4)
    expect(rendered(mergeStatements(EXAMPLE_FIRST_SCREEN, reversed(EXAMPLE_PATCH)))).toEqual(rendered(merged));
    expect(parser.parse(merged).queryStatements.map((q) => q.statementId)).toEqual(["cq"]);
  });

  it("the children-under-five patch merges onto Example 1 with zero errors", () => {
    const merged = mergeStatements(EXAMPLE_FIRST_SCREEN, CHILDREN_PATCH);
    expectClean(parser.parse(merged));
    expect(merged).toContain("frm = Form(\"reg\", btns, [fNm, fPh, fSz, fCh, fNd])");
    expect(rendered(mergeStatements(EXAMPLE_FIRST_SCREEN, reversed(CHILDREN_PATCH)))).toEqual(rendered(merged));
  });

  it("the parser rejects an input type the library does not have (why Example 1 uses \"text\")", () => {
    const r = parser.parse(EXAMPLE_FIRST_SCREEN.replace('"080", "text"', '"080", "tel"'));
    expect(r.meta.errors.some((e) => e.code === "type-mismatch" && e.severity !== "warning")).toBe(true);
  });
});

describe("tool contracts", () => {
  it("defines the four tools of the demo", () => {
    expect(TOOL_NAMES).toEqual(["register_household", "list_clinics", "relief_stock", "registrations_summary"]);
    expect(isToolName("list_clinics")).toBe(true);
    expect(isToolName("toString")).toBe(false);
  });

  it("gives every ToolSpec an input and an output JSON Schema and the right hints (A3)", () => {
    for (const t of TOOL_SPECS) {
      expect(t.inputSchema).toMatchObject({ type: "object" });
      expect(t.outputSchema).toMatchObject({ type: "object" });
      expect(t.description).toBe(toolContracts[t.name as keyof typeof toolContracts].description);
    }
    const byName = Object.fromEntries(TOOL_SPECS.map((t) => [t.name, t]));
    expect(byName.register_household?.annotations).toEqual({ destructiveHint: false });
    for (const n of ["list_clinics", "relief_stock", "registrations_summary"]) {
      expect(byName[n]?.annotations).toEqual({ readOnlyHint: true });
    }
    expect(byName.register_household?.inputSchema).toMatchObject({
      required: ["name", "size", "need"],
      properties: { size: { enum: ["1", "3", "5"] }, need: { enum: ["food", "water", "med", "shelter"] } },
    });
    expect(byName.list_clinics?.inputSchema).not.toHaveProperty("required");
  });

  it("validates untrusted input with the Zod schemas", () => {
    const reg = toolContracts.register_household.input;
    expect(reg.safeParse({ name: "Ada Obi", size: "3", need: "water" }).success).toBe(true);
    expect(reg.safeParse({ name: "A", size: "3", need: "water" }).success).toBe(false);
    expect(reg.safeParse({ name: "Ada", size: "4", need: "water" }).success).toBe(false);
    expect(reg.safeParse({ name: "Ada", size: "3", need: "fuel" }).success).toBe(false);
  });
});

describe("system prompt", () => {
  it("the committed prompt and spec match a fresh generation (run `pnpm gen` if this fails)", () => {
    expect(generated("system-prompt.txt")).toBe(`${library.prompt(promptOptions)}\n`);
    expect(spec).toEqual(JSON.parse(JSON.stringify({ ...library.toSpec(), schema: library.toJSONSchema() })));
  });

  it("the server's React-free path (spec + options) produces the same prompt as the library", () => {
    for (const editMode of [false, true]) {
      expect(generateSystemPrompt({ library: spec, promptOptions: turnPromptOptions(editMode) })).toBe(
        library.prompt(turnPromptOptions(editMode)),
      );
    }
  });

  it("lists only the kept components, every tool and both examples", () => {
    expect(Object.keys(spec.components).sort()).toEqual([...KEEP].sort());
    const prompt = generated("system-prompt.txt");
    for (const name of TOOL_NAMES) expect(prompt).toContain(name);
    expect(prompt).toContain(EXAMPLE_FIRST_SCREEN);
    expect(prompt).toContain(EXAMPLE_PATCH);
    expect(prompt).toContain("Every character costs airtime");
  });

  it("edit mode changes the prompt", () => {
    expect(library.prompt(turnPromptOptions(true))).not.toBe(library.prompt(turnPromptOptions(false)));
  });
});

describe("library hash", () => {
  it("is the same from the generated spec and from the live library", async () => {
    const a = await libraryHash(spec.schema);
    const b = await libraryHash(library.toJSONSchema());
    expect(a).toEqual(b);
    expect(a.version).toBe(LIBRARY_VERSION);
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("ignores key order but not content", async () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}');
    const one = await libraryHash({ a: 1, b: 2 });
    expect(await libraryHash({ b: 2, a: 1 })).toEqual(one);
    expect((await libraryHash({ a: 1, b: 3 })).sha256).not.toBe(one.sha256);
  });
});

describe("tool results on the way back (SPEC §13)", () => {
  it("keeps at most five rows, rounds numbers to one decimal, and drops undeclared fields", () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({ name: `Clinic ${i}`, km: i + 0.123456, open: true, phoneNumber: "555" }));
    const out = trimToolResult("list_clinics", { rows, extra: 1 }) as { rows: Record<string, unknown>[] };
    expect(Object.keys(out)).toEqual(["rows"]);
    expect(out.rows).toHaveLength(RESULT_MAX_ROWS);
    expect(out.rows[2]).toEqual({ name: "Clinic 2", km: 2.1, open: true });
  });

  it("leaves results that are already small unchanged", () => {
    expect(trimToolResult("register_household", { id: "H-0042", packs: 3 })).toEqual({ id: "H-0042", packs: 3 });
    expect(trimToolResult("not_a_tool", { a: 1.234 })).toEqual({ a: 1.234 });
  });

  it("marks the three read tools as read-only, and only them", () => {
    expect([...READ_ONLY_TOOLS].sort()).toEqual(["list_clinics", "registrations_summary", "relief_stock"]);
  });
});
