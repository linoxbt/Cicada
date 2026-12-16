import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { library } from "@cicada/library";
import { createParser } from "@openuidev/lang-core";
import { describe, expect, it } from "vitest";
import { decodeA, decodeBytes, decodeJson, encodeA, encodeAVariants, encodeJson, encodeJsonVariants } from "./codecA";
import { DICT, DICT_ID, DICT_SHA256 } from "./dict.generated";
import { Codec } from "./frames";
import { minify } from "./minify";
import { splitStatements } from "./splitter";

// The corpus lives at the repo root (SPEC §10); these tests read it directly.
const corpus = new URL("../../../corpus/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("manifest.json", corpus), "utf8")) as {
  source: string;
  programs: Array<{ id: string; heldOut: boolean }>;
};
const programs = manifest.programs.map((p) => ({ ...p, text: readFileSync(new URL(`programs/${p.id}.oui`, corpus), "utf8").trimEnd() }));
const statements = programs.flatMap((p) => p.text.split("\n"));
const jsonLines = ["action", "rpc_call", "rpc_result"].flatMap((k) =>
  readFileSync(new URL(`json/${k}.jsonl`, corpus), "utf8").split("\n").filter(Boolean),
);
const parser = createParser(library.toJSONSchema(), library.root);
const rendered = (p: string) => {
  const r = parser.parse(p);
  return { root: r.root, state: r.stateDeclarations, queries: r.queryStatements, mutations: r.mutationStatements };
};

describe("the dictionary", () => {
  it("matches its recorded SHA-256 and stays within 8 KB", () => {
    const sha = createHash("sha256").update(DICT).digest("hex");
    expect(sha).toBe(DICT_SHA256);
    expect(readFileSync(new URL("../dict/dict-v1.sha256", import.meta.url), "utf8")).toBe(`${sha}  dict-v1.bin\n`);
    expect(Buffer.compare(readFileSync(new URL("../dict/dict-v1.bin", import.meta.url)), DICT)).toBe(0);
    expect(DICT.length).toBeLessThanOrEqual(8192);
    expect(DICT_ID).toBe(1);
  });
});

describe("codec A", () => {
  it("round-trips every corpus statement", () => {
    expect(statements.length).toBeGreaterThan(0);
    for (const s of statements) {
      const e = encodeA(s);
      expect(decodeA(e.bytes, e.codec), s).toBe(s);
    }
  });

  it("round-trips every corpus JSON payload", () => {
    expect(jsonLines.length).toBeGreaterThanOrEqual(60);
    for (const line of jsonLines) {
      const value = JSON.parse(line) as unknown;
      const e = encodeJson(value);
      expect(decodeJson(e.bytes, e.codec)).toEqual(value);
      expect(decodeA(e.bytes, e.codec)).toBe(line);
    }
  });

  it("falls back to raw when deflate does not help", () => {
    const e = encodeA("a=1");
    expect(e.codec).toBe(Codec.RAW);
    expect(new TextDecoder().decode(e.bytes)).toBe("a=1");
    expect(decodeA(e.bytes, e.codec)).toBe("a=1");
  });

  it("compresses statements the dictionary has seen", () => {
    const s = 'fNm=FormControl("Head of household",Input("nm","Full name","text",{required:true},$nm))';
    const e = encodeA(s);
    expect(e.codec).toBe(Codec.A);
    expect(e.bytes.length).toBeLessThan(s.length * 0.7);
  });

  it("needs the dictionary to decode", () => {
    const s = statements.find((x) => encodeA(x).codec === Codec.A)!;
    const e = encodeA(s);
    expect(decodeA(e.bytes, e.codec, new Uint8Array(0))).not.toBe(s);
  });

  it("returns null for corrupt or unknown input instead of throwing", () => {
    expect(decodeA(new Uint8Array([0xff, 0xff, 0xff, 0xff]), Codec.A)).toBeNull();
    expect(decodeA(new Uint8Array([0xc3, 0x28]), Codec.RAW)).toBeNull(); // invalid UTF-8
    expect(decodeBytes(new Uint8Array([1]), Codec.B)).toBeNull();
    expect(decodeJson(new TextEncoder().encode("{oops"), Codec.RAW)).toBeUndefined();
  });

  it("makes the corpus smaller than minified raw, on average per statement", () => {
    // M5 proper uses the held-out programs; until the model corpus exists there are none,
    // and this checks the training statements instead.
    const set = programs.some((p) => p.heldOut) ? programs.filter((p) => p.heldOut) : programs;
    const stmts = set.flatMap((p) => p.text.split("\n"));
    const raw = stmts.reduce((n, s) => n + new TextEncoder().encode(s).length, 0);
    const coded = stmts.reduce((n, s) => n + encodeA(s).bytes.length, 0);
    expect(coded).toBeLessThan(raw);
  });
});

describe("both encodings for retransmissions (A16)", () => {
  it("puts the smaller first, matches encodeA, and both decode to the statement", () => {
    for (const s of statements) {
      const [first, other] = encodeAVariants(s);
      expect(first).toEqual(encodeA(s));
      expect(first.bytes.length).toBeLessThanOrEqual(other.bytes.length);
      expect(new Set([first.codec, other.codec])).toEqual(new Set([Codec.A, Codec.RAW]));
      expect(decodeA(first.bytes, first.codec)).toBe(s);
      expect(decodeA(other.bytes, other.codec)).toBe(s);
    }
  });

  it("does the same for return-path JSON", () => {
    const value = { ok: true, d: { id: "H-0042" } };
    const [first, other] = encodeJsonVariants(value);
    expect(first).toEqual(encodeJson(value));
    expect(decodeJson(other.bytes, other.codec)).toEqual(value);
  });
});

describe("minify over the corpus", () => {
  it("leaves every corpus statement unchanged, and it parses the same as the original", () => {
    for (const s of statements) expect(minify(s), s).toBe(s);
    for (const p of programs) {
      const split = splitStatements(p.text);
      expect(split.map((x) => x.text).join("\n")).toBe(p.text);
      for (const s of split) expect(rendered(minify(s.text))).toEqual(rendered(s.text));
    }
  });
});

describe("decompression limit", () => {
  it("refuses a payload that inflates past 64 KB, and keeps decoding normal ones", async () => {
    const { deflateRaw } = await import("pako");
    const { MAX_DECODED_BYTES, decodeBytes } = await import("./codecA");
    const { DICT } = await import("./dict.generated");
    const bomb = deflateRaw(new Uint8Array(MAX_DECODED_BYTES + 1), { level: 9, dictionary: DICT });
    expect(bomb.length).toBeLessThan(300);
    expect(decodeBytes(bomb, 1)).toBeNull();
    const ok = deflateRaw(new Uint8Array(MAX_DECODED_BYTES), { level: 9, dictionary: DICT });
    expect(decodeBytes(ok, 1)?.length).toBe(MAX_DECODED_BYTES);
    expect(decodeBytes(new Uint8Array([1, 2, 3]), 1)).toBeNull();
  });
});
