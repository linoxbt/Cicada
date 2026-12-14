// A18: the nearby link in real browsers. The console uses the laptop's hub (the replay server's
// /api/link, reached through the console's dev server), and two phones join it over Wi-Fi from
// their own browser profiles, as two handsets would. Both get the screen in seconds, each has
// its own address, and a tap on one phone is answered on that phone alone.
import { expect, test } from "@playwright/test";
import { allAcked, watchErrors } from "./demo";

test("two phones join over Wi-Fi, get one screen, and a tap is answered on the phone that tapped", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const laptop = await browser.newContext();
  const handsets = [await browser.newContext({ viewport: { width: 412, height: 915 } }), await browser.newContext({ viewport: { width: 412, height: 915 } })];
  const con = await laptop.newPage();
  const phones = await Promise.all(handsets.map((c) => c.newPage()));
  const errors = watchErrors([con, ...phones]);

  await con.goto(`${baseURL}/`);
  await con.getByLabel("Transport").selectOption("nearby");
  await expect(con.getByTestId("nearby")).toContainText("Hub open");
  await con.getByRole("button", { name: "Reset" }).click();
  await expect(con.getByRole("button", { name: "Send" })).toBeEnabled();

  for (const p of phones) {
    await p.goto(`${baseURL}/phone/?transport=wifi`);
    await expect(p.getByTestId("status")).toHaveText("Connected over Wi-Fi");
  }
  const addresses = await Promise.all(phones.map(async (p) => ((await p.getByTestId("address").textContent()) ?? "").replace("Phone ", "").trim()));
  expect(new Set(addresses).size).toBe(2);

  // The console's roll call (every 3 s on a fast link) finds both.
  await con.getByRole("button", { name: "Find phones" }).click();
  const roster = con.getByTestId("roster");
  for (const a of addresses) await expect(roster).toContainText(`Phone ${a}`, { timeout: 15_000 });
  await expect(con.getByText("2 phones in sync")).toBeVisible();

  const t0 = Date.now();
  await con.getByRole("button", { name: "Send" }).click();
  await con.waitForFunction(allAcked, null, { timeout: 60_000 });
  for (const p of phones) {
    const screen = p.getByTestId("screen");
    for (const label of ["Head of household", "Urgent need"]) await expect(screen.getByText(label)).toBeVisible();
    await expect(screen.getByRole("button", { name: "Register" })).toBeVisible();
  }
  // Model replay included: over sound this screen takes about a minute on the air alone.
  const firstScreenMs = Date.now() - t0;
  expect(firstScreenMs).toBeLessThan(30_000);
  test.info().annotations.push({ type: "first screen to two phones", description: `${firstScreenMs} ms` });

  // Phone A registers: the tool runs on the laptop and the clinics patch comes back to A only.
  const [a, b] = phones as [typeof phones[0], typeof phones[0]];
  await a.getByTestId("screen").getByPlaceholder("Full name").fill("Amina Bello");
  await b.getByTestId("screen").getByPlaceholder("Full name").fill("Tunde Okoro");
  await a.getByTestId("screen").getByRole("button", { name: "Register" }).click();
  await expect(a.getByTestId("screen").getByRole("cell", { name: "Market Road Aid Point" })).toBeVisible({ timeout: 60_000 });
  await expect(a.getByTestId("screen").getByPlaceholder("Full name")).toHaveValue("Amina Bello");
  await b.waitForTimeout(3000);
  await expect(b.getByTestId("screen").getByRole("cell", { name: "Market Road Aid Point" })).toHaveCount(0);
  await expect(b.getByTestId("screen").getByPlaceholder("Full name")).toHaveValue("Tunde Okoro");

  expect(errors).toEqual([]);
  await Promise.all([laptop.close(), ...handsets.map((c) => c.close())]);
});
