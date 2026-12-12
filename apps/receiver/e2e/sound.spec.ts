// The phone over sound, in a real browser (PHASES Phase 4): Chromium's fake microphone plays
// the reference first screen as ggwave frames (sound-fixture.ts, written by global setup),
// and the phone page decodes it through getUserMedia, the capture worklet and ggwave, then
// renders it. The phone answers through its (fake) speaker; nobody hears that here.
import { expect, test } from "@playwright/test";

test("the phone hears the whole first screen through its microphone and renders it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto("/phone/");
  // Sound needs a tap first.
  await expect(page.getByText("Put the phone near the laptop")).toBeVisible();
  await page.getByTestId("listen").click();
  await expect(page.getByText("Waiting for the laptop")).toBeVisible({ timeout: 15_000 });

  const status = page.getByTestId("status");
  await expect(status).toContainText(/Receiving \d+/, { timeout: 30_000 });
  const screen = page.getByTestId("screen");
  // The header arrives first (the root and hdr go out first); the form follows.
  await expect(screen).toContainText("Register household", { timeout: 40_000 });
  await expect(status).toContainText(/Received \d+ bytes/, { timeout: 90_000 });
  for (const text of ["Flood relief, Ward 4", "Head of household", "Urgent need", "Register"]) await expect(screen).toContainText(text);

  // The details sheet shows what the microphone did.
  await page.getByRole("button", { name: /Details/ }).click();
  await expect(page.getByText(/fast · DSS on · 120 B/i)).toBeVisible();
  await expect(page.getByText(/^on · 48 kHz/)).toBeVisible();
  expect(errors).toEqual([]);
});
