// Gate B (SPEC §16, PHASES Phase 3): the console and the phone in two tabs of one browser,
// talking over the broadcast transport. The replay server supplies the model's answers.
import { expect, test } from "@playwright/test";
import { allAcked, expectHudMatchesBench, openConsole, openPhone, registrations, runDemo, statusesOf, watchErrors } from "./demo";

const LOSS = 0.3;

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
  await expect(screen.getByText(/^Packs: [123]$/)).toBeVisible();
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
  await runDemo(con, phone);
  expect(errors).toEqual([]);
});
