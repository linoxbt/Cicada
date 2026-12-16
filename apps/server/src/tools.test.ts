import { describe, expect, it } from "vitest";
import { DemoStore, FIRST_COUNTER, packsFor } from "./store";
import { runTool } from "./tools";

const ok = (r: ReturnType<typeof runTool>) => {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.result;
};

describe("register_household", () => {
  it("gives the demo's first household the id H-0042", () => {
    const store = new DemoStore();
    expect(FIRST_COUNTER).toBe(41);
    expect(ok(runTool("register_household", { name: "Ada Obi", size: "5", need: "water" }, store))).toEqual({ id: "H-0042", packs: 3 });
    expect(ok(runTool("register_household", { name: "Bo Eze", size: "1", need: "food" }, store))).toEqual({ id: "H-0043", packs: 1 });
  });

  it("allocates packs by household size", () => {
    expect([packsFor("1"), packsFor("3"), packsFor("5")]).toEqual([1, 2, 3]);
  });

  it("keeps an optional phone and records the registration", () => {
    const store = new DemoStore();
    ok(runTool("register_household", { name: "Ada Obi", phone: "0803", size: "3", need: "med" }, store));
    ok(runTool("register_household", { name: "Bo Eze", size: "3", need: "med" }, store));
    expect(store.all.map((r) => r.phone)).toEqual(["0803", undefined]);
    expect(store.all[1]).not.toHaveProperty("phone");
  });

  it("rejects untrusted arguments without registering anything", () => {
    const store = new DemoStore();
    for (const args of [
      { name: "A", size: "3", need: "med" },
      { name: "Ada", size: "4", need: "med" },
      { name: "Ada", size: "3", need: "fuel" },
      { name: 42, size: "3", need: "med" },
      null,
      "Ada",
    ]) {
      const r = runTool("register_household", args, store);
      expect(r.ok, JSON.stringify(args)).toBe(false);
      if (!r.ok) expect(r.error.code).toBe("invalid-args");
    }
    expect(store.all).toHaveLength(0);
    expect(store.nextId("H")).toBe("H-0042"); // the counter did not move
  });
});

describe("list_clinics", () => {
  const store = new DemoStore();
  const names = (need?: string) => (ok(runTool("list_clinics", need ? { need } : {}, store)) as { rows: { name: string }[] }).rows.map((r) => r.name);

  it("returns open places for the need, closest first", () => {
    expect(names("med")).toEqual(["Riverside Health Post", "St. Anne Clinic"]);
    expect(names("water")).toEqual(["Market Road Aid Point"]); // the Ferry Junction tank is closed
    expect(names("shelter")).toEqual(["Old School Shelter"]);
  });

  it("returns the 3 closest open places when no need is given", () => {
    expect(names()).toEqual(["Market Road Aid Point", "Riverside Health Post", "Old School Shelter"]);
  });

  it("returns rows in the contract's shape", () => {
    expect(ok(runTool("list_clinics", { need: "food" }, store))).toEqual({ rows: [{ name: "Market Road Aid Point", km: 0.9, open: true }] });
  });
});

describe("relief_stock", () => {
  it("returns the seed stock and cannot be changed through the result", () => {
    const store = new DemoStore();
    const first = ok(runTool("relief_stock", {}, store)) as { rows: { item: string; qty: number }[] };
    expect(first.rows).toContainEqual({ item: "Water sachets", qty: 2_300 });
    expect(first.rows).toHaveLength(5);
    first.rows[0]!.qty = 0;
    expect((ok(runTool("relief_stock", {}, store)) as typeof first).rows[0]!.qty).toBe(140);
  });
});

describe("registrations_summary", () => {
  it("counts today's registrations by need, listing every need", () => {
    let now = new Date(2026, 11, 12, 9, 0);
    const store = new DemoStore(() => now);
    ok(runTool("register_household", { name: "Ada", size: "1", need: "water" }, store));
    now = new Date(2026, 11, 13, 9, 0); // next day
    ok(runTool("register_household", { name: "Bo", size: "1", need: "water" }, store));
    ok(runTool("register_household", { name: "Cy", size: "1", need: "med" }, store));
    expect(ok(runTool("registrations_summary", {}, store))).toEqual({
      rows: [
        { need: "food", count: 0 },
        { need: "water", count: 1 },
        { need: "med", count: 1 },
        { need: "shelter", count: 0 },
      ],
    });
  });
});

describe("today in the venue's time zone (audit A11)", () => {
  it("counts by the configured zone, not the server's UTC clock", () => {
    // 23:30 UTC on Dec 12 is already Dec 13 in Lagos (UTC+1).
    let now = new Date(Date.UTC(2026, 11, 12, 23, 30));
    const lagos = new DemoStore(() => now, "Africa/Lagos");
    const utc = new DemoStore(() => now, "UTC");
    for (const s of [lagos, utc]) ok(runTool("register_household", { name: "Ada", size: "1", need: "water" }, s));
    now = new Date(Date.UTC(2026, 11, 13, 9, 0));
    const water = (s: DemoStore) => (ok(runTool("registrations_summary", {}, s)) as { rows: { need: string; count: number }[] }).rows[1]?.count;
    expect(water(lagos)).toBe(1); // same Lagos day
    expect(water(utc)).toBe(0); // a new UTC day
  });

  it("refuses an unknown zone at start", () => {
    expect(() => new DemoStore(undefined, "Mars/Olympus")).toThrow(RangeError);
  });
});

describe("runTool", () => {
  it("refuses unknown tools, including inherited object keys", () => {
    for (const name of ["delete_everything", "toString", "__proto__", "constructor"]) {
      const r = runTool(name, {}, new DemoStore());
      expect(r).toMatchObject({ ok: false, error: { code: "tool-not-found" } });
    }
  });

  it("treats missing arguments as an empty object", () => {
    expect(runTool("relief_stock", undefined, new DemoStore()).ok).toBe(true);
  });

  it("reset() restores the counter and clears registrations", () => {
    const store = new DemoStore();
    ok(runTool("register_household", { name: "Ada", size: "1", need: "food" }, store));
    store.reset();
    expect(store.all).toHaveLength(0);
    expect(ok(runTool("register_household", { name: "Ada", size: "1", need: "food" }, store))).toMatchObject({ id: "H-0042" });
  });
});
