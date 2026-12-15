import { describe, expect, it } from "vitest";
import { IDENTITY_KEY, loadIdentity, saveIdentity } from "./identity";

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe("phone identity", () => {
  it("keeps the address, nonce and return counters across a reload", () => {
    const s = memory();
    const id = loadIdentity(s);
    saveIdentity(s, { ...id, counters: { msgId: 17, callId: 4 } });
    const again = loadIdentity(s);
    expect(again.address).toBe(id.address);
    expect([...again.nonce]).toEqual([...id.nonce]);
    expect(again.counters).toEqual({ msgId: 17, callId: 4 });
  });

  it("starts the counters at a random point when none were saved", () => {
    const s = memory();
    s.setItem(IDENTITY_KEY, JSON.stringify({ address: 9, nonce: "01020304" }));
    const id = loadIdentity(s, () => 0.5);
    expect(id.address).toBe(9);
    expect(id.counters).toEqual({ msgId: 128, callId: 128 });
  });

  it("ignores saved counters out of range", () => {
    const s = memory();
    s.setItem(IDENTITY_KEY, JSON.stringify({ address: 9, nonce: "01020304", counters: { msgId: 300, callId: 2 } }));
    expect(loadIdentity(s, () => 0).counters).toEqual({ msgId: 1, callId: 0 });
  });
});
