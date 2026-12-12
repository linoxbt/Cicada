import { library } from "@cicada/library";
import { EXAMPLE_FIRST_SCREEN, EXAMPLE_PATCH } from "@cicada/library";
import { createParser, mergeStatements } from "@openuidev/lang-core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { programHash } from "./hash";
import { minify } from "./minify";
import { Priority, SendQueue, classify, references } from "./priority";
import { StatementSplitter, splitStatements } from "./splitter";

const parser = createParser(library.toJSONSchema(), library.root);

/** What a program renders as: the tree, state and data statements, without parser metadata. */
const rendered = (program: string) => {
  const r = parser.parse(program);
  return {
    root: r.root,
    state: r.stateDeclarations,
    queries: r.queryStatements,
    mutations: r.mutationStatements,
    errors: r.meta.errors,
  };
};

/** Statements that stress strings, escapes, operators, comments and multi-line layout. */
const TRICKY = `root = Stack([hdr, note, ok, lst])
hdr = CardHeader("a = b (c) [d] {e}", 'it\\'s "quoted"')
note = TextContent("say \\"hi\\" \\\\ then = done")
lst = Stack([
  TextContent("one"),   # a comment with "quotes" and (brackets
  TextContent('two // not a comment'),
  TextContent("three") // trailing comment
])
$n = 3
$neg = -1.5e2
ok = $n >= 2 && $n != 5 || !($n <= -1)
  ? Callout("success", "Big", "n " + $n)
  : null
lbl = $n == 3 ? "three" : $n == 2 ? "two" : "other"`;

describe("StatementSplitter", () => {
  it("splits the prompt examples into one statement per line", () => {
    const stmts = splitStatements(EXAMPLE_FIRST_SCREEN);
    expect(stmts.map((s) => s.name)).toEqual(["root", "hdr", "$nm", "$ph", "$sz", "$nd", "frm", "fNm", "fPh", "fSz", "fNd", "reg", "btns", "ok"]);
    expect(stmts.filter((s) => s.isState).map((s) => s.name)).toEqual(["$nm", "$ph", "$sz", "$nd"]);
    expect(stmts.map((s) => s.text).join("\n")).toBe(EXAMPLE_FIRST_SCREEN);
  });

  it("keeps =, brackets and escaped quotes inside strings, and joins lines inside brackets and ternaries", () => {
    const stmts = splitStatements(TRICKY);
    expect(stmts.map((s) => s.name)).toEqual(["root", "hdr", "note", "lst", "$n", "$neg", "ok", "lbl"]);
    expect(stmts.find((s) => s.name === "lst")!.text).not.toContain("a comment with");
    expect(stmts.find((s) => s.name === "lst")!.text).toContain("two // not a comment");
    expect(stmts.find((s) => s.name === "ok")!.text).toContain(': null');
  });

  it("drops code fences, blank lines, prose and comment lines", () => {
    const text = "Here's your form:\n\n```openui\n# layout first\nroot = Stack([a])\n\n\na = TextContent(\"x\")\n```\nHope it helps!\n";
    expect(splitStatements(text).map((s) => s.text)).toEqual(['root = Stack([a])', 'a = TextContent("x")']);
  });

  it("drops a statement with nothing after =, as lang-core does", () => {
    expect(splitStatements("a =\nb = 1\nc = ")).toEqual([{ name: "b", text: "b = 1", isState: false }]);
  });

  it("flushes the final statement at the end of the stream", () => {
    const s = new StatementSplitter();
    expect(s.push('root = Stack([a])\na = TextContent("x")')).toEqual([{ name: "root", text: "root = Stack([a])", isState: false }]);
    expect(s.end()).toEqual([{ name: "a", text: 'a = TextContent("x")', isState: false }]);
  });

  it("emits a statement as soon as the next line starts, not before", () => {
    const s = new StatementSplitter();
    expect(s.push("a = 1\n")).toEqual([]);
    expect(s.push("  \n")).toEqual([]);
    expect(s.push("b")).toEqual([{ name: "a", text: "a = 1", isState: false }]);
    expect(s.end()).toEqual([]); // "b" never became a statement
  });

  it("gives the same statements however the stream is chunked", () => {
    const whole = splitStatements(TRICKY + "\n" + EXAMPLE_FIRST_SCREEN);
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 12 }), { maxLength: 400 }), (sizes) => {
        const text = TRICKY + "\n" + EXAMPLE_FIRST_SCREEN;
        const s = new StatementSplitter();
        const got = [];
        let at = 0;
        for (const n of sizes) {
          got.push(...s.push(text.slice(at, at + n)));
          at += n;
        }
        got.push(...s.push(text.slice(at)), ...s.end());
        expect(got).toEqual(whole);
      }),
      { numRuns: 300 },
    );
  });

  it("agrees with the parser: the split statements parse to the same program", () => {
    for (const program of [EXAMPLE_FIRST_SCREEN, TRICKY]) {
      const joined = splitStatements(program).map((s) => s.text).join("\n");
      expect(rendered(joined)).toEqual(rendered(program));
    }
  });
});

describe("minify", () => {
  it("removes whitespace and comments outside strings only", () => {
    expect(minify('fNm = FormControl("Head of household", Input("nm", "Full name", "text", {required: true}, $nm))')).toBe(
      'fNm=FormControl("Head of household",Input("nm","Full name","text",{required:true},$nm))',
    );
    expect(minify('a = "x  y" # note')).toBe('a="x  y"');
  });

  it("keeps a space only where tokens would merge", () => {
    expect(minify("a = 1 .5")).toBe("a=1 .5");
    expect(minify("a = b == c")).toBe("a=b==c");
    expect(minify("a = b = = c")).toBe("a=b= =c");
    expect(minify("a = x - -1")).toBe("a=x--1");
    expect(minify("a = 2 e")).toBe("a=2 e");
  });

  it("parses to the same program for every example and stress statement", () => {
    for (const program of [EXAMPLE_FIRST_SCREEN, EXAMPLE_PATCH, TRICKY]) {
      const stmts = splitStatements(program);
      for (const s of stmts) {
        expect(rendered(minify(s.text)), s.name).toEqual(rendered(s.text));
      }
      expect(rendered(stmts.map((s) => minify(s.text)).join("\n"))).toEqual(rendered(program));
    }
  });

  it("is idempotent", () => {
    for (const s of splitStatements(TRICKY + "\n" + EXAMPLE_FIRST_SCREEN)) expect(minify(minify(s.text))).toBe(minify(s.text));
  });

  it("saves bytes on the first screen", () => {
    const raw = EXAMPLE_FIRST_SCREEN.length;
    const min = splitStatements(EXAMPLE_FIRST_SCREEN).map((s) => minify(s.text)).join("\n").length;
    expect(min).toBeLessThan(raw * 0.9);
  });
});

describe("send priority", () => {
  const stmts = splitStatements(EXAMPLE_FIRST_SCREEN);

  it("classifies by the statement's own right-hand side", () => {
    const p = (name: string) => classify(stmts.find((s) => s.name === name)!);
    expect(p("root")).toBe(Priority.ROOT);
    expect(p("$nm")).toBe(Priority.SKELETON);
    expect(p("fNm")).toBe(Priority.COMPONENT);
    expect(p("reg")).toBe(Priority.DATA_CALL);
    expect(classify({ name: "cq", text: 'cq = Query("list_clinics", {need: $nd}, {rows: []})' })).toBe(Priority.DATA_CALL);
    expect(classify({ name: "rows", text: "rows = [1, 2, 3]" })).toBe(Priority.LITERAL);
    expect(classify({ name: "cfg", text: "cfg = {a: 1}" })).toBe(Priority.LITERAL);
    expect(classify({ name: "t", text: 't = "Ward 4"' })).toBe(Priority.LITERAL);
    expect(classify({ name: "t", text: 't = "Ward " + $w' })).toBe(Priority.COMPONENT);
    expect(classify({ name: "ok", text: "ok = reg.status == \"success\" ? A : null" })).toBe(Priority.COMPONENT);
  });

  it("finds the names root refers to, not calls, members or keywords", () => {
    expect(references("root = Stack([hdr, frm, ok])")).toEqual(new Set(["hdr", "frm", "ok"]));
    expect(references('x = reg.status == "success" ? Callout(a, $b) : null')).toEqual(new Set(["reg", "a", "$b"]));
  });

  it("serves root, then its children and state, then the rest, keeping emission order within a priority", () => {
    const q = new SendQueue<(typeof stmts)[number]>();
    for (const s of stmts) q.push(s);
    expect(q.size).toBe(stmts.length);
    const order: string[] = [];
    for (let s = q.shift(); s; s = q.shift()) order.push(s.name);
    expect(order).toEqual(["root", "hdr", "$nm", "$ph", "$sz", "$nd", "frm", "ok", "fNm", "fPh", "fSz", "fNd", "btns", "reg"]);
  });

  it("promotes statements that were waiting when root arrives", () => {
    const q = new SendQueue<{ name: string; text: string }>();
    q.push({ name: "lst", text: "lst = [1]" });
    q.push({ name: "a", text: 'a = TextContent("x")' });
    q.push({ name: "b", text: 'b = TextContent("y")' });
    q.push({ name: "root", text: "root = Stack([b])" });
    expect(q.peekAll().map((s) => s.name)).toEqual(["root", "b", "a", "lst"]);
    expect(q.shift()?.name).toBe("root");
  });
});

describe("programHash", () => {
  it("is the first 4 bytes of SHA-256 over the statements joined with newlines", async () => {
    // SHA-256("a=1\nb=2") = 5d9c... computed independently with node:crypto.
    const { createHash } = await import("node:crypto");
    const expected = createHash("sha256").update("a=1\nb=2").digest().subarray(0, 4);
    expect([...(await programHash(["a=1", "b=2"]))]).toEqual([...expected]);
  });

  it("is the same for sender and receiver whatever order statements arrived in", async () => {
    const minified = splitStatements(EXAMPLE_FIRST_SCREEN).map((s) => minify(s.text));
    const sender = await programHash(minified);
    // The receiver stores statements by seq as they arrive, then hashes in seq order.
    const bySeq = new Map<number, string>();
    const arrival = minified.map((text, seq) => ({ seq, text })).reverse();
    for (const { seq, text } of arrival) bySeq.set(seq, text);
    const receiver = await programHash([...bySeq.keys()].sort((a, b) => a - b).map((k) => bySeq.get(k)!));
    expect(receiver).toEqual(sender);
    expect(await programHash([...minified].reverse())).not.toEqual(sender);
  });
});

describe("merge", () => {
  it("renders the same whatever order the patch statements arrive in", () => {
    const patch = splitStatements(EXAMPLE_PATCH).map((s) => minify(s.text));
    const base = splitStatements(EXAMPLE_FIRST_SCREEN).map((s) => minify(s.text)).join("\n");
    const expected = rendered(mergeStatements(base, patch.join("\n")));
    expect(expected.errors).toEqual([]);
    const perms = (xs: string[]): string[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));
    for (const order of perms(patch)) expect(rendered(mergeStatements(base, order.join("\n")))).toEqual(expected);
  });
});
