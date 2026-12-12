import { DICT_ID as SHIPPED_ID, DICT_SHA256 } from "@cicada/protocol";
import { C1_DICT_SHA256 } from "@cicada/bench";
import { describe, expect, it } from "vitest";
import { DICT_ID, buildArtifacts, freezeConflict, readFrozen, staleFiles } from "./dict-artifacts";

describe("dictionary files", () => {
  const a = buildArtifacts();

  it("the committed files are exactly what pnpm dict:build writes from the committed corpus", () => {
    expect(staleFiles(a.files)).toEqual([]);
  });

  it("the protocol and the benchmark use the dictionaries that were built", () => {
    expect(SHIPPED_ID).toBe(DICT_ID);
    expect(DICT_SHA256).toBe(a.sha256);
    expect(C1_DICT_SHA256).toBe(a.c1Sha);
  });

  it("a frozen dictionary is never changed under the same dictId", () => {
    expect(freezeConflict(readFrozen(), DICT_ID, a.sha256)).toBeNull();
  });
});

describe("freeze rule", () => {
  const frozen = { "1": { sha256: "aa".repeat(32), frozenAt: "2026-12-16", corpus: "model" } };

  it("allows the frozen bytes, and any bytes under an unfrozen id", () => {
    expect(freezeConflict(frozen, 1, "aa".repeat(32))).toBeNull();
    expect(freezeConflict(frozen, 2, "bb".repeat(32))).toBeNull();
    expect(freezeConflict({}, 1, "bb".repeat(32))).toBeNull();
  });

  it("refuses other bytes under a frozen id, and says to bump DICT_ID", () => {
    expect(freezeConflict(frozen, 1, "bb".repeat(32))).toMatch(/frozen on 2026-12-16.*Bump DICT_ID/);
  });
});
