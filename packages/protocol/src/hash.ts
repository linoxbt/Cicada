// Program hash (SPEC §9): the first 4 bytes of SHA-256 over the minified statements joined
// with "\n" in seq order. Sender and receiver both compute it; a mismatch after reassembly
// is ERROR 0x03. Uses Web Crypto, like the library hash, so it runs in Node and browsers.

import type { Hash4 } from "./payloads";

/** `statements[i]` is the minified text of seq i. */
export async function programHash(statements: readonly string[]): Promise<Hash4> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(statements.join("\n")));
  return new Uint8Array(digest, 0, 4).slice();
}
