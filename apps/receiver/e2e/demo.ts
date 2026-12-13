// Shared browser-test steps for the console and phone tabs (Gate B, Gate D and the soak).
import { readFileSync } from "node:fs";
import { type Page, expect } from "@playwright/test";

export async function openConsole(page: Page, loss: number, duplicate = 0): Promise<void> {
  await page.goto("/");
  await page.getByLabel("Transport").selectOption("broadcast");
  await page.getByLabel("Loss").fill(String(loss));
  await page.getByLabel("Duplicate").fill(String(duplicate));
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
}

export async function openPhone(page: Page, loss: number): Promise<void> {
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto(`/phone/?transport=broadcast&loss=${loss}`);
  await expect(page.getByText("Waiting for the laptop")).toBeVisible();
  // Record every status the bar shows; some last well under a second.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { statuses: string[] }).statuses = seen;
    const bar = document.querySelector("header")!;
    const note = () => {
      const t = document.querySelector("[data-testid=status]")?.textContent ?? "";
      if (seen[seen.length - 1] !== t) seen.push(t);
    };
    new MutationObserver(note).observe(bar, { subtree: true, childList: true, characterData: true });
    note();
  });
}

export interface BenchRow {
  id: string;
  set: string;
  openuiRaw: number;
  codecA: number;
  jsonRaw: number;
  jsonDeflated: number;
}
export const bench = JSON.parse(readFileSync(new URL("../../../docs/bench-bytes.json", import.meta.url), "utf8")) as { rows: BenchRow[] };
export const benchRow = (id: string) => bench.rows.find((r) => r.set === "demo" && r.id === id)!;

/** M10: both HUDs show exactly what `pnpm bench` reports for the same screen. */
export async function expectHudMatchesBench(con: Page, phone: Page, id: string): Promise<void> {
  const want = benchRow(id);
  const hud = (key: string) => con.getByTestId(`hud-${key}`).locator(".mono");
  const B = (n: number) => `${n.toLocaleString("en-US")} B`;
  await expect(hud("raw")).toHaveText(B(want.openuiRaw));
  await expect(hud("codec")).toHaveText(B(want.codecA));
  await expect(hud("json")).toHaveText(B(want.jsonRaw));
  await expect(hud("json-deflated")).toHaveText(B(want.jsonDeflated));
  const sheet = phone.getByRole("button", { name: /Details/ });
  if ((await sheet.getAttribute("aria-expanded")) !== "true") await sheet.click();
  await expect(phone.getByTestId("bytes-raw")).toHaveText(`${want.openuiRaw} B`);
  await expect(phone.getByTestId("bytes-codec")).toHaveText(`${want.codecA} B`);
  await expect(phone.getByTestId("bytes-json")).toHaveText(`${want.jsonRaw} B`);
  await expect(phone.getByTestId("bytes-json-deflated")).toHaveText(`${want.jsonDeflated} B`);
  await expect(phone.getByTestId("bytes")).toContainText(`as JSON ${want.jsonRaw} B`);
}

/** The demo's records on the server: households registered today, all needs together. */
let probe = 0;
export async function registrations(): Promise<number> {
  const res = await fetch("http://127.0.0.1:8797/api/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "registrations_summary", args: {}, callKey: `probe:${Date.now()}:${++probe}` }),
  });
  const r = (await res.json()) as { ok: boolean; data: { rows: { count: number }[] } };
  expect(r.ok).toBe(true);
  return r.data.rows.reduce((n, row) => n + row.count, 0);
}

export const statusesOf = (page: Page) => page.evaluate(() => (window as unknown as { statuses: string[] }).statuses);

export const allAcked = () => {
  const chips = [...document.querySelectorAll(".chip")];
  return chips.length > 0 && chips.every((c) => c.classList.contains("acked"));
};

export function watchErrors(pages: Page[]): string[] {
  const errors: string[] = [];
  for (const p of pages) {
    p.on("pageerror", (e) => errors.push(String(e)));
    p.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
  }
  return errors;
}

/**
 * The demo script (docs/DEMO.md) on a console and phone that are already open and reset: the
 * first screen, a typed form, Register, the clinic table, and the children-under-five patch with
 * fCh lost once. Returns when every statement is acknowledged and the HUD matches `pnpm bench`.
 */
/** Prompt 1 of the demo script, as the console pre-fills it. */
export const FIRST_PROMPT = "I'm a flood relief volunteer in Ward 4. Register a household.";

export async function runDemo(con: Page, phone: Page): Promise<void> {
  const screen = phone.getByTestId("screen");
  const phoneSent = () => phone.locator("dt:text-is('Phone sent') + dd").innerText();
  const laptopHeard = () => con.getByTestId("hud-phone").locator(".mono").innerText();

  // 0:10 prompt 1; 0:15 the header first, then the fields one by one.
  await con.getByLabel("Prompt").fill(FIRST_PROMPT);
  await con.getByRole("button", { name: "Send" }).click();
  await expect(screen).toContainText("Register household", { timeout: 60_000 });
  await con.waitForFunction(allAcked, null, { timeout: 150_000 });
  await expectHudMatchesBench(con, phone, "first-screen");

  // 0:50 the volunteer fills the form: nothing goes over the air.
  const sentBefore = await phoneSent();
  const heardBefore = await laptopHeard();
  await screen.getByPlaceholder("Full name").fill("Amina Bello");
  await screen.getByPlaceholder("080").fill("08031234567");
  await screen.getByRole("combobox").first().click();
  await phone.getByRole("option", { name: "5+" }).click();
  await screen.getByRole("combobox").nth(1).click();
  await phone.getByRole("option", { name: "Water" }).click();
  await phone.waitForTimeout(3000);
  expect(await phoneSent()).toBe(sentBefore);
  expect(await laptopHeard()).toBe(heardBefore);

  // 1:10 Register: one tool call over the air, then the callout.
  await screen.getByRole("button", { name: "Register" }).click();
  await expect(screen.getByText("Packs: 3")).toBeVisible({ timeout: 60_000 });
  await expect(con.getByLabel("Turn log")).toContainText("RPC register_household → H-0042");
  // 1:25 the action brings the clinic table under the form; the typed values stay.
  await expect(screen.getByRole("cell", { name: "Market Road Aid Point" })).toBeVisible({ timeout: 150_000 });
  await expect(screen.getByPlaceholder("Full name")).toHaveValue("Amina Bello");
  await con.waitForFunction(allAcked, null, { timeout: 60_000 });

  // 1:50 the children-under-five patch, with fCh lost on its first transmission (the console's
  // rehearsal for covering the phone's microphone).
  // What the phone shows while it waits for the lost card, noted as it happens.
  await phone.evaluate(() => {
    const seen: { form: boolean; field: boolean }[] = [];
    (window as unknown as { waiting: typeof seen }).waiting = seen;
    new MutationObserver(() => {
      if (document.querySelector("[data-testid=status]")?.textContent !== "Waiting for 1 card") return;
      const screen = document.querySelector("[data-testid=screen]")!;
      seen.push({ form: !!screen.querySelector("input[placeholder='Full name']"), field: (screen.textContent ?? "").includes("Children under 5") });
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await con.getByRole("button", { name: "Arm" }).click();
  await con.getByLabel("Prompt").fill("Add a field for children under five");
  await con.getByRole("button", { name: "Send" }).click();
  await expect(screen.getByText("Children under 5")).toBeVisible({ timeout: 180_000 });
  // Part of the patch landed first: the form was there, without the new field.
  const waiting = await phone.evaluate(() => (window as unknown as { waiting: { form: boolean; field: boolean }[] }).waiting);
  expect(waiting.length, "the phone showed Waiting for 1 card").toBeGreaterThan(0);
  expect(waiting[0]).toEqual({ form: true, field: false });
  await con.waitForFunction(allAcked, null, { timeout: 60_000 });
  await expect(screen.getByPlaceholder("Full name")).toHaveValue("Amina Bello");
  await expect(screen.getByRole("cell", { name: "Market Road Aid Point" })).toBeVisible();
  await expect(con.getByLabel("Turn log")).toContainText("fCh lost on purpose");

  // 2:15 the HUD: bytes over the air against JSON for the same screen.
  await expectHudMatchesBench(con, phone, "children-patch");
  expect(await registrations()).toBe(1);
}
