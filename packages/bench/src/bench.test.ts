import { readFileSync } from "node:fs";
import { encodeA } from "@cicada/protocol";
import { describe, expect, it } from "vitest";
import { c1Json, deflatedSize, jsonBytes, measureMessage, messageBytes, screenAfter, sentStatements } from "./measure";
import { astToThesysC1Json, toThesysC1 } from "./thesys-c1-converter";

const replay = (f: string) => readFileSync(new URL(`../../../corpus/replay/${f}`, import.meta.url), "utf8");
const utf8 = (s: string) => new TextEncoder().encode(s);

describe("Thesys C1 converter (OpenUI's, unchanged)", () => {
  const ast = {
    type: "element",
    typeName: "Stack",
    statementId: "root",
    partial: false,
    props: { children: [{ type: "element", typeName: "TextContent", props: { text: "hi", __typename: "x" } }], gap: null },
  };

  it("turns element nodes into component and props, dropping the parser's bookkeeping", () => {
    expect(toThesysC1(ast)).toEqual({ component: { component: "Stack", props: { children: [{ component: "TextContent", props: { text: "hi" } }], gap: null } }, error: null });
  });

  it("pretty-prints like OpenUI's sample files", () => {
    expect(astToThesysC1Json(ast)).toBe(JSON.stringify(toThesysC1(ast), null, 2));
  });
});

describe("byte measures", () => {
  const first = sentStatements(replay("first-screen.oui"));

  it("splits and minifies like the sender's pipeline", () => {
    expect(first).toHaveLength(14);
    expect(first[0]).toBe("root=Stack([hdr,frm,ok])");
  });

  it("OpenUI raw and codec A are per-statement sums of what the frames carry", () => {
    const m = messageBytes(first);
    expect(m.statements).toBe(14);
    expect(m.openuiRaw).toBe(first.reduce((a, s) => a + utf8(s).length, 0));
    expect(m.codecA).toBe(first.reduce((a, s) => a + encodeA(s).bytes.length, 0));
    expect(m.codecA).toBeLessThan(m.openuiRaw);
  });

  it("JSON is the whole screen as minified C1, deflated no larger than raw", () => {
    const program = first.join("\n");
    const json = c1Json(program)!;
    expect(JSON.parse(json).component.component).toBe("Stack");
    const j = jsonBytes(program);
    expect(j.jsonRaw).toBe(utf8(json).length);
    expect(j.jsonDeflated).toBeLessThanOrEqual(j.jsonRaw);
    expect(deflatedSize(utf8("ab"), new Uint8Array(0))).toBe(2); // raw wins when deflate would grow it
  });

  it("an empty program renders nothing, so JSON counts 0", () => {
    expect(jsonBytes("")).toEqual({ jsonRaw: 0, jsonDeflated: 0 });
  });

  it("a patch is measured as its statements on the air, and the whole merged screen as JSON", () => {
    const base = first.join("\n");
    const patch = sentStatements(replay("clinics-patch.oui"));
    const m = measureMessage(base, patch, true);
    expect(m.statements).toBe(patch.length);
    expect(m.openuiRaw).toBe(messageBytes(patch).openuiRaw);
    expect(m.jsonRaw).toBe(jsonBytes(screenAfter(base, patch, true)).jsonRaw);
    expect(m.jsonRaw).toBeGreaterThan(jsonBytes(base).jsonRaw);
  });

  it("matches the committed benchmark report for the demo screens (M10's reference)", () => {
    const report = JSON.parse(readFileSync(new URL("../../../docs/bench-bytes.json", import.meta.url), "utf8")) as { rows: { id: string; set: string; openuiRaw: number; codecA: number; jsonRaw: number; jsonDeflated: number }[] };
    let screen = "";
    for (const [file, patch] of [["first-screen", false], ["clinics-patch", true], ["children-patch", true]] as const) {
      const st = sentStatements(replay(`${file}.oui`));
      const m = measureMessage(screen, st, patch);
      const row = report.rows.find((r) => r.set === "demo" && r.id === file)!;
      expect({ openuiRaw: m.openuiRaw, codecA: m.codecA, jsonRaw: m.jsonRaw, jsonDeflated: m.jsonDeflated }).toEqual({ openuiRaw: row.openuiRaw, codecA: row.codecA, jsonRaw: row.jsonRaw, jsonDeflated: row.jsonDeflated });
      screen = screenAfter(screen, st, patch);
    }
  });
});
