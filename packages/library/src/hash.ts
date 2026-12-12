// The library hash sent in HELLO (SPEC §7, A5): the package version and a SHA-256 of the
// library's JSON Schema. It takes the schema as input, so the server can compute it from the
// generated spec without loading React, and both sides agree byte for byte.
// Uses Web Crypto, available in Node 20+ and in browsers on secure origins.

import pkg from "../package.json" with { type: "json" };

export const LIBRARY_VERSION: string = pkg.version;

export interface LibraryHash {
  version: string;
  /** Lowercase hex SHA-256 of the canonical JSON of the schema. */
  sha256: string;
}

/** JSON with object keys sorted at every level, so key order never changes the hash. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v === null || typeof v !== "object" || Array.isArray(v)) return v;
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) sorted[k] = (v as Record<string, unknown>)[k];
    return sorted;
  });
}

export async function libraryHash(schema: unknown, version = LIBRARY_VERSION): Promise<LibraryHash> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(schema)));
  const sha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return { version, sha256 };
}
