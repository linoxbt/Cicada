import { EXAMPLE_FIRST_SCREEN, EXAMPLE_PATCH } from "@cicada/library/examples";
import type { OutboundMessage, OutStatement } from "@cicada/link";
import { describe, expect, it } from "vitest";
import { TurnPipeline } from "./pipeline";
import { readSse } from "./sse";
import { statementErrors } from "./validate";

function fakeMessage() {
  const pushed: OutStatement[] = [];
  let ended = false;
  const msg: OutboundMessage = { msgId: 7, push: (s) => pushed.push(s), end: async () => void (ended = true) };
  return { msg, pushed, ended: () => ended };
}

const stream = (p: TurnPipeline, text: string) => {
  for (let i = 0; i < text.length; i += 9) p.push(text.slice(i, i + 9));
};

describe("TurnPipeline", () => {
  it("queues every statement of a valid program, minified, as it streams in", async () => {
    const m = fakeMessage();
    let opened = 0;
    const p = new TurnPipeline("", false, { open: () => (opened++, m.msg), fix: async () => "" });
    stream(p, "```\n" + EXAMPLE_FIRST_SCREEN + "\n```\n");
    expect(m.pushed.length).toBeGreaterThan(10); // most statements leave before the model finishes
    const r = await p.end();
    expect(r).toMatchObject({ msgId: 7, dropped: [] });
    expect(m.pushed.map((s) => s.name)[0]).toBe("root");
    expect(m.pushed.find((s) => s.name === "hdr")!.text).toBe('hdr=CardHeader("Register household","Flood relief, Ward 4")');
    expect(opened).toBe(1);
    expect(m.ended()).toBe(true);
  });

  it("validates a patch against the committed base", async () => {
    const m = fakeMessage();
    const p = new TurnPipeline(EXAMPLE_FIRST_SCREEN, true, { open: () => m.msg, fix: async () => "" });
    stream(p, EXAMPLE_PATCH + "\n");
    const r = await p.end();
    expect(r.dropped).toEqual([]);
    expect(r.sent.map((s) => s.name)).toEqual(["root", "cq", "cl"]);
  });

  it("asks for one fix, sends the corrected statement, and drops what stays broken", async () => {
    const m = fakeMessage();
    const fixes: string[] = [];
    const p = new TurnPipeline("", false, {
      open: () => m.msg,
      fix: async (stmt) => {
        fixes.push(stmt);
        return stmt.startsWith("hdr") ? 'hdr = CardHeader("Ward 4")' : 'bad = Nope("still")';
      },
    });
    stream(p, 'root = Stack([hdr, bad])\nhdr = Heading("Ward 4")\nbad = Banana(1)\n');
    const r = await p.end();
    expect(fixes).toEqual(['hdr = Heading("Ward 4")', "bad = Banana(1)"]);
    expect(r.sent.map((s) => s.name)).toEqual(["root", "hdr"]);
    expect(r.dropped).toEqual(["bad"]);
  });

  it("opens no message when nothing survives", async () => {
    let opened = 0;
    const p = new TurnPipeline("", false, { open: () => (opened++, fakeMessage().msg), fix: async () => "" });
    stream(p, "Sorry, I cannot help with that.\n");
    expect(await p.end()).toMatchObject({ msgId: null, sent: [] });
    expect(opened).toBe(0);
  });
});

describe("statementErrors", () => {
  it("flags unknown components and unknown tools, not forward references", () => {
    expect(statementErrors("root = Stack([a, b])", "root")).toEqual([]);
    expect(statementErrors('root = Stack([x])\nx = Heading("a")', "x")[0]!.code).toBe("unknown-component");
    const frm = 'frm = Form("reg", btns, [])';
    expect(statementErrors(`root = Stack([frm])\n${frm}`, "frm", frm)).toEqual([]); // btns comes later
    expect(statementErrors(`root = Stack([frm])\n${frm}`, "frm").map((e) => e.code)).toEqual(["null-required"]);
    expect(statementErrors('q = Query("get_weather", {}, {rows: []})', "q")[0]!.code).toBe("unknown-tool");
  });
});

describe("readSse", () => {
  it("parses events split across chunks", async () => {
    const body = 'event: delta\ndata: {"text":"a"}\n\nevent: done\ndata: {"mode":"full"}\n\n';
    const chunks = [body.slice(0, 10), body.slice(10, 31), body.slice(31)];
    const res = new Response(new ReadableStream({ start: (c) => (chunks.forEach((x) => c.enqueue(new TextEncoder().encode(x))), c.close()) }));
    const out = [];
    for await (const e of readSse(res)) out.push(e);
    expect(out).toEqual([
      { event: "delta", data: '{"text":"a"}' },
      { event: "done", data: '{"mode":"full"}' },
    ]);
  });
});
