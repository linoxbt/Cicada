// Gate B (SPEC §16, PHASES Phase 3): the console and the phone in two tabs of one browser,
// talking over the broadcast transport. The replay server supplies the model's answers.
import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";

const LOSS = 0.3;

async function openConsole(page: Page, loss: number): Promise<void> {
  await page.goto("/");
  await page.getByLabel("Transport").selectOption("broadcast");
  await page.getByLabel("Loss").fill(String(loss));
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

test("a tap on the phone runs the tool on the laptop and brings back the patch", async ({ context }) => {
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
