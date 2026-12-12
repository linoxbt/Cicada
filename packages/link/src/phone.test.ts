import { describe, expect, it } from "vitest";
import { VirtualClock } from "@cicada/transport";
import { actionPayload, formStateOf, phoneToolProvider, RemoteToolError, stableKey, SupersededCallError, travels } from "./phone";

// The event a real Register tap produced in the browser (OpenUI 1.3.0), recorded on Dec 12.
const REGISTER_TAP = {
  type: "continue_conversation",
  params: { context: { need: "water" } },
  humanFriendlyMessage: "Registered household",
  formState: { $nm: "Amina Bello", $ph: "", $sz: "1", $nd: "water" },
  formName: "reg",
};
const DEFAULTS = { $nm: "", $ph: "", $sz: "1", $nd: "food" };

describe("actionPayload", () => {
  it("keeps only what differs from the declared defaults", () => {
    expect(actionPayload(REGISTER_TAP, DEFAULTS)).toEqual({
      t: "c",
      m: "Registered household",
      c: { need: "water" },
      f: { $nm: "Amina Bello", $nd: "water" },
    });
  });

  it("omits empty fields and an empty form", () => {
    expect(actionPayload({ type: "continue_conversation", params: { context: {} }, humanFriendlyMessage: "Hi", formState: { $a: "" } })).toEqual({
      t: "c",
      m: "Hi",
    });
  });

  it("drops undeclared fields only when empty, and keeps other action types by name", () => {
    expect(actionPayload({ type: "custom", humanFriendlyMessage: "", formState: { $x: 0, $y: null } })).toEqual({ t: "custom", f: { $x: 0 } });
  });

  it("round-trips to the full form state on the laptop", () => {
    const p = actionPayload(REGISTER_TAP, DEFAULTS);
    expect(formStateOf(p, DEFAULTS)).toEqual(REGISTER_TAP.formState);
  });

  it("is smaller than the raw event", () => {
    const raw = JSON.stringify({ t: "c", m: REGISTER_TAP.humanFriendlyMessage, c: REGISTER_TAP.params.context, f: REGISTER_TAP.formState });
    expect(JSON.stringify(actionPayload(REGISTER_TAP, DEFAULTS)).length).toBeLessThan(raw.length);
  });
});

describe("phoneToolProvider", () => {
  it("returns d on success and throws the tool's error text otherwise", async () => {
    const calls: [string, unknown][] = [];
    const link = {
      call: async (name: string, args: Record<string, unknown>) => {
        calls.push([name, args]);
        return name === "list_clinics" ? { ok: true, d: { rows: [] } } : { ok: false, e: "name is required" };
      },
    };
    const tools = phoneToolProvider(link, ["list_clinics", "register_household"]);
    expect(Object.keys(tools)).toEqual(["list_clinics", "register_household"]);
    await expect(tools.list_clinics!({ need: "food" })).resolves.toEqual({ rows: [] });
    const err = await tools.register_household!({}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RemoteToolError);
    expect((err as Error).message).toBe("name is required");
    expect(calls).toEqual([
      ["list_clinics", { need: "food" }],
      ["register_household", {}],
    ]);
  });
});

describe("phoneToolProvider: cache and debounce (SPEC §13)", () => {
  const READ = new Set(["list_clinics", "relief_stock"]);
  function setup() {
    const clock = new VirtualClock();
    const sent: [string, unknown][] = [];
    const link = {
      call: async (name: string, args: Record<string, unknown>) => {
        sent.push([name, args]);
        await new Promise<void>((r) => clock.setTimeout(r, 100)); // the air
        return { ok: true, d: { name, args, n: sent.length } };
      },
    };
    const tools = phoneToolProvider(link, ["list_clinics", "relief_stock", "register_household"], { readOnly: READ, clock });
    return { clock, sent, tools };
  }

  it("sends a read tool's first call at once and answers the same arguments from cache", async () => {
    const { clock, sent, tools } = setup();
    const a = tools.list_clinics!({ need: "water" });
    expect(sent).toHaveLength(1);
    await clock.advance(200);
    const first = await a;
    // Same arguments: no air at all.
    await expect(tools.list_clinics!({ need: "water" })).resolves.toBe(first);
    expect(sent).toHaveLength(1);
  });

  it("shares one call between two callers while it is in flight", async () => {
    const { clock, sent, tools } = setup();
    const a = tools.relief_stock!({});
    const b = tools.relief_stock!({});
    await clock.advance(200);
    expect(await a).toBe(await b);
    expect(sent).toHaveLength(1);
  });

  it("waits 2 s before a re-run and coalesces to the latest arguments", async () => {
    const { clock, sent, tools } = setup();
    void tools.list_clinics!({ need: "water" });
    await clock.advance(200);
    const med = tools.list_clinics!({ need: "med" }).catch((e: unknown) => e);
    await clock.advance(1000);
    const food = tools.list_clinics!({ need: "food" });
    await clock.advance(1900);
    expect(sent).toHaveLength(1); // still inside the new wait
    await clock.advance(300);
    expect(sent.map(([, a]) => a)).toEqual([{ need: "water" }, { need: "food" }]);
    expect(await med).toBeInstanceOf(SupersededCallError);
    await clock.advance(200);
    await expect(food).resolves.toMatchObject({ args: { need: "food" } });
  });

  it("switching back to earlier arguments costs nothing", async () => {
    const { clock, sent, tools } = setup();
    void tools.list_clinics!({ need: "water" });
    await clock.advance(200);
    void tools.list_clinics!({ need: "med" });
    await clock.advance(2500);
    await expect(tools.list_clinics!({ need: "water" })).resolves.toMatchObject({ args: { need: "water" } });
    expect(sent).toHaveLength(2);
  });

  it("never caches or delays a mutation, and a mutation clears the read cache", async () => {
    const { clock, sent, tools } = setup();
    void tools.relief_stock!({});
    await clock.advance(200);
    const r1 = tools.register_household!({ name: "Amina" });
    const r2 = tools.register_household!({ name: "Amina" });
    expect(sent.filter(([n]) => n === "register_household")).toHaveLength(2);
    await clock.advance(200);
    await Promise.all([r1, r2]);
    // The stock may have changed: the next read goes back over the air (after the re-run wait).
    const again = tools.relief_stock!({});
    await clock.advance(2300);
    await again;
    expect(sent.filter(([n]) => n === "relief_stock")).toHaveLength(2);
  });

  it("does not cache failures", async () => {
    const clock = new VirtualClock();
    let n = 0;
    const link = { call: async () => (++n === 1 ? { ok: false, e: "busy" } : { ok: true, d: n }) };
    const tools = phoneToolProvider(link, ["relief_stock"], { readOnly: new Set(["relief_stock"]), clock });
    await expect(tools.relief_stock!({})).rejects.toBeInstanceOf(RemoteToolError);
    const again = tools.relief_stock!({});
    await clock.advance(2000);
    await expect(again).resolves.toBe(2);
  });

  it("makes equal keys for equal arguments", () => {
    expect(stableKey({ b: 1, a: { d: [2, { y: 1, x: 0 }], c: null } })).toBe(stableKey({ a: { c: null, d: [2, { x: 0, y: 1 }] }, b: 1 }));
  });
});

describe("travels", () => {
  it("sends assistant and custom actions back, keeps links on the phone", () => {
    expect(travels({ type: "continue_conversation" })).toBe(true);
    expect(travels({ type: "custom_thing" })).toBe(true);
    expect(travels({ type: "open_url" })).toBe(false);
  });
});
