import { describe, expect, it } from "vitest";
import { STORAGE_KEY, clear, load, save } from "./persist";

class Memory {
  map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

const SAVED = {
  program: 'root=Stack([hdr])\nhdr=CardHeader("Register household","Ward 4")\n$nm=""',
  session: 42,
  library: "abc123",
  formState: { $nm: "Amina Bello", $sz: "3" },
};

describe("phone persistence", () => {
  it("round-trips the program, session, library and form state", () => {
    const m = new Memory();
    save(m, SAVED);
    expect(load(m)).toEqual(SAVED);
  });

  it("stores an OpenUI message with the session attribute (SPEC §12, A5)", () => {
    const m = new Memory();
    save(m, SAVED);
    const raw = m.getItem(STORAGE_KEY)!;
    expect(raw).toContain("session=42");
    expect(raw).toContain("Amina Bello");
  });

  it("an empty program (after a new session) still keeps the session", () => {
    const m = new Memory();
    save(m, { ...SAVED, program: "", formState: {} });
    expect(load(m)).toEqual({ ...SAVED, program: "", formState: {} });
  });

  it("returns null for nothing, garbage, or a bad session", () => {
    const m = new Memory();
    expect(load(m)).toBeNull();
    m.setItem(STORAGE_KEY, "not a message");
    expect(load(m)).toBeNull();
    save(m, { ...SAVED, session: 0 });
    expect(load(m)).toBeNull();
    expect(load(null)).toBeNull();
  });

  it("ignores storage that throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(() => save(broken, SAVED)).not.toThrow();
    expect(load(broken)).toBeNull();
    expect(() => clear(broken)).not.toThrow();
  });

  it("clear forgets it", () => {
    const m = new Memory();
    save(m, SAVED);
    clear(m);
    expect(load(m)).toBeNull();
  });
});
