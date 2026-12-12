// The byte numbers of the HUD and of `pnpm bench` (SPEC §10 "JSON baseline", §15). One
// implementation, so the console, the phone and the benchmark report the same numbers (M10).
//
// - OpenUI raw: the message's statements as the sender sends them (split, minified), summed.
// - OpenUI codec A: each statement deflated with the protocol dictionary, or raw if smaller,
//   summed. This is the payload the frames carry.
// - JSON raw: the screen as Thesys C1 JSON (OpenUI's own converter), minified.
// - JSON deflated: that JSON deflated in one piece with a C1 dictionary built the same way from
//   the same corpus, or raw if smaller.
//
// C1 JSON has no patch form, so the JSON numbers are always for the whole screen the message
// leaves on the phone. Deflating the JSON in one piece gives it context across the screen that
// per-statement codec A does not get. Both choices favour JSON.

import spec from "@cicada/library/spec" with { type: "json" };
import { encodeA, minify, splitStatements } from "@cicada/protocol";
import { createParser, type LibrarySpec, mergeStatements } from "@openuidev/lang-core";
import { deflateRaw } from "pako";
import { C1_DICT } from "./c1-dict.generated";
import { toThesysC1 } from "./thesys-c1-converter";

const librarySpec = spec as LibrarySpec;
if (!librarySpec.schema) throw new Error("generated spec has no JSON Schema: run `pnpm gen`");
const parser = createParser(librarySpec.schema, librarySpec.root);
const utf8 = new TextEncoder();

export interface MessageBytes {
  statements: number;
  openuiRaw: number;
  codecA: number;
}

export interface JsonBytes {
  jsonRaw: number;
  jsonDeflated: number;
}

export interface ScreenBytes extends MessageBytes, JsonBytes {}

/** The statements of a program or patch text, as the sender's pipeline sends them. */
export function sentStatements(text: string): string[] {
  return splitStatements(text).map((s) => minify(s.text));
}

/** OpenUI raw and codec A of the statements one message carries (already minified). */
export function messageBytes(statements: readonly string[]): MessageBytes {
  let openuiRaw = 0;
  let codecA = 0;
  for (const s of statements) {
    openuiRaw += utf8.encode(s).length;
    codecA += encodeA(s).bytes.length;
  }
  return { statements: statements.length, openuiRaw, codecA };
}

/** The screen as minified Thesys C1 JSON, or null when the program renders nothing yet. */
export function c1Json(program: string): string | null {
  const root = parser.parse(program).root;
  return root ? JSON.stringify(toThesysC1(root)) : null;
}

/** Deflates a C1 document with the C1 dictionary, keeping raw when that is smaller. */
export function deflatedSize(bytes: Uint8Array, dict: Uint8Array = C1_DICT): number {
  const z = deflateRaw(bytes, dict.length ? { level: 9, dictionary: dict } : { level: 9 });
  return Math.min(z.length, bytes.length);
}

/** JSON raw and deflated for the whole screen `program` renders. */
export function jsonBytes(program: string, dict: Uint8Array = C1_DICT): JsonBytes {
  const json = c1Json(program);
  if (json === null) return { jsonRaw: 0, jsonDeflated: 0 };
  const bytes = utf8.encode(json);
  return { jsonRaw: bytes.length, jsonDeflated: deflatedSize(bytes, dict) };
}

/** The program on the phone after a message: a full program replaces the base, a patch merges. */
export function screenAfter(base: string, statements: readonly string[], patch: boolean): string {
  const text = statements.join("\n");
  return patch ? mergeStatements(base, text) : text;
}

/** All four numbers for one message. */
export function measureMessage(base: string, statements: readonly string[], patch: boolean): ScreenBytes {
  return { ...messageBytes(statements), ...jsonBytes(screenAfter(base, statements, patch)) };
}
