import { readFileSync } from "node:fs";
import type { ChatRequest, ChatStreamer } from "@cicada/server/model";
import { EXAMPLE_FIRST_SCREEN, EXAMPLE_PATCH } from "@cicada/library/examples";
import { describe, expect, it } from "vitest";
import { buildDictionary, candidates, selectSection } from "./dict";
import { readCorpus, readJsonCorpus } from "./files";
import { generateCorpus } from "./generate";
import { buildJsonCorpus, trimResult } from "./json";
import { CORPUS_PROMPTS } from "./prompts";
import { SPEC_PROGRAMS } from "./spec-programs";

/** A fake model: answers from a script keyed by the last user message. */
function fakeModel(answers: Record<string, string[]>): { streamer: ChatStreamer; requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  const streamer: ChatStreamer = async function* (req) {
    requests.push(req);
    const prompt = req.messages.at(-1)!.content;
    const queue = answers[prompt];
    if (!queue?.length) throw new Error(`no scripted answer for ${prompt}`);
    const text = queue.length > 1 ? queue.shift()! : queue[0]!;
    for (let i = 0; i < text.length; i += 40) yield { text: text.slice(i, i + 40) };
    yield { text: "", usage: { promptTokens: 1000, completionTokens: Math.ceil(text.length / 4) } };
  };
  return { streamer, requests };
}

describe("CORPUS_PROMPTS", () => {
  it("holds 30 prompts: 10 demo, 15 general, 5 patches, with 10 general screens held out", () => {
    expect(CORPUS_PROMPTS).toHaveLength(30);
    expect(new Set(CORPUS_PROMPTS.map((p) => p.id)).size).toBe(30);
    const held = CORPUS_PROMPTS.filter((p) => p.heldOut);
    expect(held).toHaveLength(10);
    expect(held.every((p) => p.id.startsWith("gen-") && p.base === undefined)).toBe(true);
    const ids = CORPUS_PROMPTS.map((p) => p.id);
    for (const p of CORPUS_PROMPTS) if (p.base) expect(ids.indexOf(p.base)).toBeLessThan(ids.indexOf(p.id));
  });
});

describe("generateCorpus", () => {
  const prompts = [
    { id: "a", prompt: "first", heldOut: false },
    { id: "b", prompt: "follow", base: "a", heldOut: false },
  ];

  it("sends full screens and patches the way the server does, and stores minified statements", async () => {
    const { streamer, requests } = fakeModel({
      first: ["Here you go:\n```\n" + EXAMPLE_FIRST_SCREEN + "\n```"],
      follow: [EXAMPLE_PATCH],
    });
    const out = await generateCorpus(streamer, "m", prompts);
    expect(out.map((p) => [p.id, p.clean, p.attempts])).toEqual([["a", true, 1], ["b", true, 1]]);
    expect(out[0]!.program.split("\n")[0]).toBe("root=Stack([hdr,frm,ok])");
    expect(requests[0]!.maxTokens).toBe(900);
    expect(requests[1]!.maxTokens).toBe(300);
    expect(requests[1]!.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(requests[1]!.messages[1]!.content).toBe(EXAMPLE_FIRST_SCREEN);
    expect(requests[1]!.system).not.toBe(requests[0]!.system); // edit-mode prompt
  });

  it("retries an unclean answer up to three times, then keeps the last one marked unclean", async () => {
    const { streamer, requests } = fakeModel({ first: ['root = Stack([x])\nx = Nope("bad")'] });
    const out = await generateCorpus(streamer, "m", prompts.slice(0, 1));
    expect(out[0]!.clean).toBe(false);
    expect(out[0]!.attempts).toBe(3);
    expect(requests).toHaveLength(3);
  });

  it("stops retrying once an answer is clean", async () => {
    const { streamer, requests } = fakeModel({ first: ["not a program", EXAMPLE_FIRST_SCREEN] });
    const out = await generateCorpus(streamer, "m", prompts.slice(0, 1));
    expect(out[0]!.clean).toBe(true);
    expect(out[0]!.attempts).toBe(2);
    expect(requests).toHaveLength(2);
  });
});

describe("buildJsonCorpus", () => {
  const sources = SPEC_PROGRAMS.map((p) => ({ id: p.id, program: p.text, ...("base" in p ? { base: p.base } : {}) }));

  it("produces at least 20 samples of each kind in the SPEC §13 shapes", () => {
    const s = buildJsonCorpus(sources);
    expect(s.action.length).toBeGreaterThanOrEqual(20);
    expect(s.rpc_call.length).toBeGreaterThanOrEqual(20);
    expect(s.rpc_result).toHaveLength(s.rpc_call.length);
    for (const a of s.action as Array<Record<string, unknown>>) {
      expect(a.t).toBe("c");
      expect(a.m).toBe("Registered household");
      expect(Object.keys(a).every((k) => ["t", "m", "c", "f"].includes(k))).toBe(true);
    }
    const names = new Set((s.rpc_call as Array<{ n: string }>).map((c) => c.n));
    expect(names).toEqual(new Set(["register_household", "list_clinics"]));
    expect(s.rpc_result[0]).toEqual({ ok: true, d: { id: "H-0042", packs: expect.any(Number) } });
  });

  it("is deterministic", () => {
    expect(JSON.stringify(buildJsonCorpus(sources))).toBe(JSON.stringify(buildJsonCorpus(sources)));
  });

  it("drops form fields left at their declared default", () => {
    const s = buildJsonCorpus(sources);
    for (const a of s.action as Array<{ f?: Record<string, unknown> }>) expect(a.f?.ph).not.toBe("");
  });

  it("trims results to 5 rows and 1 decimal", () => {
    expect(trimResult({ rows: [1.26, 2, 3, 4, 5, 6.04] })).toEqual({ rows: [1.3, 2, 3, 4, 5] });
  });
});

describe("dictionary builder", () => {
  it("only keeps substrings found in at least two documents", () => {
    const c = candidates(["uniqueAAAA shared-text", "shared-text uniqueBBBB"]).map((x) => x.s);
    expect(c).toContain("shared-text");
    expect(c.some((s) => s.includes("AAAA"))).toBe(false);
  });

  it("puts the most valuable string last and skips strings it already holds", () => {
    const docs = ['=FormControl("a")', '=FormControl("b")', '=FormControl("c")', 'Input("x")', 'Input("y")'];
    const sel = selectSection(docs, 64);
    expect(sel.at(-1)).toBe('=FormControl("');
    for (let i = 0; i < sel.length; i++) for (let j = 0; j < sel.length; j++) if (i !== j) expect(sel[j]!.includes(sel[i]!)).toBe(false);
  });

  it("respects the byte budgets: JSON section first, at most 1 KB, 8 KB in all", () => {
    const programs = Array.from({ length: 40 }, (_, i) => `p${i}=Stack([a${i},b${i}])\n` + EXAMPLE_FIRST_SCREEN.replaceAll("hdr", `h${i}`));
    const json = Array.from({ length: 40 }, (_, i) => JSON.stringify({ n: "register_household", a: { name: `N${i}`, size: "3" } }));
    const d = buildDictionary(programs, json);
    expect(new TextEncoder().encode(d.jsonSection).length).toBeLessThanOrEqual(1024);
    expect(d.bytes.length).toBeLessThanOrEqual(8192);
    expect(new TextDecoder().decode(d.bytes).startsWith(d.jsonSection)).toBe(true);
  });

  it("rebuilds the committed dictionary byte for byte from the committed corpus", () => {
    const { programs } = readCorpus();
    const json = readJsonCorpus();
    const d = buildDictionary(programs.filter((p) => !p.heldOut).map((p) => p.program), [...json.action, ...json.rpc_call, ...json.rpc_result]);
    const committed = readFileSync(new URL("../../packages/protocol/dict/dict-v1.bin", import.meta.url));
    expect(Buffer.compare(Buffer.from(d.bytes), committed)).toBe(0);
  });

  it("rebuilds the committed JSON samples from the committed programs", () => {
    const { programs } = readCorpus();
    const fresh = buildJsonCorpus(programs);
    const committed = readJsonCorpus();
    expect(fresh.action.map((x) => JSON.stringify(x))).toEqual(committed.action);
    expect(fresh.rpc_call.map((x) => JSON.stringify(x))).toEqual(committed.rpc_call);
    expect(fresh.rpc_result.map((x) => JSON.stringify(x))).toEqual(committed.rpc_result);
  });
});

