// Program hash (SPEC §9): the first 4 bytes of SHA-256 over the minified statements joined
// with "\n" in seq order. Sender and receiver both compute it; a mismatch after reassembly
// is ERROR 0x03. Computed synchronously (see sha256.ts); `programHash` keeps the async
// signature for callers written against Web Crypto.

import type { Hash4 } from "./payloads";
import { sha256 } from "./sha256";

/** `statements[i]` is the minified text of seq i. */
export function programHashSync(statements: readonly string[]): Hash4 {
  return sha256(new TextEncoder().encode(statements.join("\n"))).slice(0, 4);
}

export async function programHash(statements: readonly string[]): Promise<Hash4> {
  return programHashSync(statements);
}
