import { describe, expect, it } from "vitest";
import { actionPayload, formStateOf, phoneToolProvider, RemoteToolError, travels } from "./phone";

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

describe("travels", () => {
  it("sends assistant and custom actions back, keeps links on the phone", () => {
    expect(travels({ type: "continue_conversation" })).toBe(true);
    expect(travels({ type: "custom_thing" })).toBe(true);
    expect(travels({ type: "open_url" })).toBe(false);
  });
});
