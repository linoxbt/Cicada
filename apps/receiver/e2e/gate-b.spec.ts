// Gate B (SPEC §16, PHASES Phase 3): the console and the phone in two tabs of one browser,
// talking over the broadcast transport. The replay server supplies the model's answers.
import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";

const LOSS = 0.3;

async function openConsole(page: Page, loss: number, duplicate = 0): Promise<void> {
  await page.goto("/");
  await page.getByLabel("Transport").selectOption("broadcast");
  await page.getByLabel("Loss").fill(String(loss));
  await page.getByLabel("Duplicate").fill(String(duplicate));
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
}

async function openPhone(page: Page, loss: number): Promise<void> {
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

interface BenchRow {
  id: string;
  set: string;
  openuiRaw: number;
  codecA: number;
  jsonRaw: number;
  jsonDeflated: number;
}
const bench = JSON.parse(readFileSync(new URL("../../../docs/bench-bytes.json", import.meta.url), "utf8")) as { rows: BenchRow[] };
const benchRow = (id: string) => bench.rows.find((r) => r.set === "demo" && r.id === id)!;

/** M10: both HUDs show exactly what `pnpm bench` reports for the same screen. */
async function expectHudMatchesBench(con: Page, phone: Page, id: string): Promise<void> {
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
async function registrations(): Promise<number> {
  const res = await fetch("http://127.0.0.1:8797/api/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "registrations_summary", args: {}, callKey: `probe:${Date.now()}:${++probe}` }),
  });
  const r = (await res.json()) as { ok: boolean; data: { rows: { count: number }[] } };
  expect(r.ok).toBe(true);
  return r.data.rows.reduce((n, row) => n + row.count, 0);
}

const statusesOf = (page: Page) => page.evaluate(() => (window as unknown as { statuses: string[] }).statuses);

const allAcked = () => {
  const chips = [...document.querySelectorAll(".chip")];
  return chips.length > 0 && chips.every((c) => c.classList.contains("acked"));
};

function watchErrors(pages: Page[]): string[] {
  const errors: string[] = [];
  for (const p of pages) {
    p.on("pageerror", (e) => errors.push(String(e)));
    p.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
  }
  return errors;
}

test("a full program renders progressively at 30% loss and recovers through NACK", async ({ context }) => {
  test.setTimeout(480_000);
  const con = await context.newPage();
  const phone = await context.newPage();
  const errors = watchErrors([con, phone]);
  await openConsole(con, LOSS);
  await openPhone(phone, LOSS);

  await con.getByRole("button", { name: "Send" }).click();

  // Sample the phone once a second until the console sees every statement confirmed.
  const renders = new Set<string>();
  let resent = false;
  const deadline = Date.now() + 450_000;
  while (!(await con.evaluate(allAcked))) {
    expect(Date.now(), "every statement confirmed in time").toBeLessThan(deadline);
    const text = await phone.getByTestId("screen").innerText();
    if (!text.includes("Waiting for the laptop")) renders.add(text);
    resent ||= (await con.locator(".chip.resent").count()) > 0;
    await phone.waitForTimeout(1000);
  }

  // Progressive: the phone showed partial screens before the whole one.
  expect(renders.size).toBeGreaterThanOrEqual(3);
  // Recovered through NACK: the phone asked for cards and the laptop resent them.
  const statuses = await statusesOf(phone);
  expect(statuses.some((s) => /^Waiting for \d+ cards?$/.test(s)), statuses.join(" | ")).toBe(true);
  expect(resent).toBe(true);
  // The phone holds exactly what the laptop sent.
  const screen = phone.getByTestId("screen");
  const mirror = await con.getByTestId("mirror").innerText();
  await expect.poll(() => screen.innerText()).toBe(mirror);
  for (const label of ["Head of household", "Phone", "People", "Urgent need"]) await expect(screen.getByText(label)).toBeVisible();
  await expect(screen.getByRole("button", { name: "Register" })).toBeVisible();
  await expect(phone.getByTestId("status")).not.toHaveText(/could not be received/);
  expect(errors).toEqual([]);
});

test("integration 2: a tap runs the tool on the laptop and the patch keeps the typed values", async ({ context }) => {
  test.setTimeout(300_000);
  const con = await context.newPage();
  const phone = await context.newPage();
  const errors = watchErrors([con, phone]);
  await openConsole(con, 0);
  await openPhone(phone, 0);

  await con.getByRole("button", { name: "Send" }).click();
  await con.waitForFunction(allAcked, null, { timeout: 150_000 });
  await expectHudMatchesBench(con, phone, "first-screen");
  const screen = phone.getByTestId("screen");
  await screen.getByPlaceholder("Full name").fill("Amina Bello");
  await screen.getByRole("button", { name: "Register" }).click();

  // register_household ran on the laptop (RPC), then the action brought the clinics patch.
  await expect(screen.getByText("Registered")).toBeVisible({ timeout: 60_000 });
  await expect(screen.getByRole("cell", { name: "Market Road Aid Point" })).toBeVisible({ timeout: 150_000 });
  await expect(screen.getByPlaceholder("Full name")).toHaveValue("Amina Bello");
  await con.waitForFunction(allAcked, null, { timeout: 60_000 });
  await expectHudMatchesBench(con, phone, "clinics-patch");
  const log = con.getByLabel("Turn log");
  await expect(log).toContainText("RPC register_household");
  await expect(log).toContainText("ACTION Registered household");
  await expect(log).toContainText("RPC list_clinics");
  expect(errors).toEqual([]);
});

test("a reload keeps the screen, the typed form and the session (SPEC §12 persistence)", async ({ context }) => {
  test.setTimeout(300_000);
  const con = await context.newPage();
  const phone = await context.newPage();
  const errors = watchErrors([con, phone]);
  await openConsole(con, 0);
  await openPhone(phone, 0);

  await con.getByRole("button", { name: "Send" }).click();
  await con.waitForFunction(allAcked, null, { timeout: 150_000 });
  const screen = phone.getByTestId("screen");
  await screen.getByPlaceholder("Full name").fill("Amina Bello");
  await phone.getByRole("button", { name: /Details/ }).click();
  const session = await phone.locator("dt:text-is('Session') + dd").innerText();
  expect(session).toMatch(/^\d+$/);

  await phone.reload();
  // Restored at once from storage: the same screen, the typed name, the same session.
  await expect(screen.getByRole("button", { name: "Register" })).toBeVisible();
  await expect(screen.getByPlaceholder("Full name")).toHaveValue("Amina Bello");
  await phone.getByRole("button", { name: /Details/ }).click();
  await expect(phone.locator("dt:text-is('Session') + dd")).toHaveText(session);

  // The laptop sends no new HELLO, so the patch only arrives if the phone kept the session.
  await screen.getByRole("button", { name: "Register" }).click();
  await expect(screen.getByRole("cell", { name: "Market Road Aid Point" })).toBeVisible({ timeout: 150_000 });
  await expect(screen.getByPlaceholder("Full name")).toHaveValue("Amina Bello");
  expect(errors).toEqual([]);
});

test("integration 3: Register creates exactly one household when frames are lost and duplicated", async ({ context }) => {
  test.setTimeout(480_000);
  const con = await context.newPage();
  const phone = await context.newPage();
  const errors = watchErrors([con, phone]);
  // The laptop hears every phone frame twice half the time; the phone loses 30% of what it
  // hears, RPC_RESULT included, so the call is retried with the same call key.
  await openConsole(con, 0, 0.5);
  await openPhone(phone, LOSS);
  expect(await registrations()).toBe(0); // Reset restarted the demo data

  await con.getByRole("button", { name: "Send" }).click();
  await con.waitForFunction(allAcked, null, { timeout: 450_000 });
  const screen = phone.getByTestId("screen");
  await screen.getByPlaceholder("Full name").fill("Amina Bello");
  await screen.getByRole("button", { name: "Register" }).click();
  await expect(screen.getByText("Registered")).toBeVisible({ timeout: 120_000 });
  // The action that follows the call brings the clinic table; by then every retry is over.
  await expect(screen.getByRole("cell", { name: "Market Road Aid Point" })).toBeVisible({ timeout: 300_000 });
  expect(await registrations()).toBe(1);
  await expect(con.getByLabel("Turn log")).toContainText("RPC register_household → H-0042");
  expect(errors).toEqual([]);
});

test("Gate D: the demo script runs end to end (docs/DEMO.md)", async ({ context }) => {
  test.setTimeout(600_000);
  const con = await context.newPage();
  const phone = await context.newPage();
  const errors = watchErrors([con, phone]);
  await openConsole(con, 0);
  await openPhone(phone, 0);
  const screen = phone.getByTestId("screen");
  const phoneSent = () => phone.locator("dt:text-is('Phone sent') + dd").innerText();
  const laptopHeard = () => con.getByTestId("hud-phone").locator(".mono").innerText();

  // 0:10 prompt 1; 0:15 the header first, then the fields one by one.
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
  expect(errors).toEqual([]);
});
