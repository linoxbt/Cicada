// End-to-end check of the spike page in real Chromium: ggwave loads in the browser, the
// self-test passes, and the full receive path (getUserMedia with processing off → AudioWorklet
// chunks → plain + DSS decoders → stats table) decodes a recorded sweep from a fake microphone.
// This proves the software path; Gate A itself still needs real speakers and a real phone.

import { expect, test } from "@playwright/test";
import { FIXTURE_RUN_ID, fixturePlan } from "./fixture";

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto("/audio-spike.html");
  await expect(page.locator("#env-secure")).toHaveText("yes");
});

test.afterEach(async ({ page }) => {
  await expect(page.locator("#banner")).not.toHaveClass(/show/);
  expect(errors, "page errors").toEqual([]);
});

test("self-test: every protocol × DSS × size round-trips inside the browser", async ({ page }) => {
  await page.click("#tab-selftest");
  await page.click("#st-run");
  const status = page.locator("#st-status");
  await expect(status).toHaveAttribute("data-total", "48", { timeout: 120_000 });
  // Never a wrong decode; small frames always decode; at most a couple of large ones may drop.
  await expect(status).toHaveAttribute("data-wrong", "0");
  const rows = page.locator('[data-testid="st-row"]');
  await expect(rows).toHaveCount(48);
  for (const row of await rows.all()) {
    const [protocol, dss, bytes, result] = await row.locator("td").allTextContents();
    if (Number.parseInt(bytes ?? "0", 10) <= 60) expect(result, `${protocol} DSS ${dss} ${bytes} B`).toBe("exact");
  }
  expect(Number(await status.getAttribute("data-ok"))).toBeGreaterThanOrEqual(44);
  await expect(page.locator("#env-rate")).toHaveText("48000 Hz");
});

test("receive: decodes the recorded sweep from the fake microphone", async ({ page }) => {
  await page.click("#rx-start");
  await expect(page.locator("#rx-status")).toContainText("Listening", { timeout: 15_000 });

  const plan = fixturePlan();
  for (const s of plan) {
    const row = page.locator(`[data-testid="rx-row"][data-setting="${FIXTURE_RUN_ID}:${s.settingId}"]`);
    // The fake mic loops the file, so every frame arrives eventually; duplicates are ignored.
    await expect(row, `setting ${s.settingId} (${s.protocol} ${s.frameBytes} B DSS ${s.dss})`).toHaveAttribute(
      "data-crc-pass",
      String(s.count),
      { timeout: 60_000 },
    );
    await expect(row).toHaveAttribute("data-exact", String(s.count));
    await expect(row).toHaveAttribute("data-expected", String(s.count));
  }
  await expect(page.locator("#rx-best")).toContainText("Best at ≥95%");
  await expect(page.locator("#rx-rejected")).toHaveText(""); // the cross-mode copies must all be classed as shadows
  await expect(page.locator("#rx-shadows")).toContainText("scrambled copies");

  await page.click("#rx-stop");
  await expect(page.locator("#rx-status")).toHaveText("Stopped");

  const download = page.waitForEvent("download");
  await page.click("#rx-csv-summary");
  const csv = await (await download).createReadStream();
  let text = "";
  for await (const chunk of csv) text += String(chunk);
  const lines = text.trim().split(/\r?\n/);
  expect(lines).toHaveLength(plan.length + 1);
  expect(lines[0]).toMatch(/^device,distance,room,/);
});

test("send: a two-frame sweep plays to the end and logs what was sent", async ({ page }) => {
  await page.click("#tab-send");
  for (const box of await page.locator('input[name="tx-protocol"], input[name="tx-size"]').all()) await box.uncheck();
  await page.check('input[name="tx-protocol"][value="AUDIBLE_FASTEST"]');
  await page.check('input[name="tx-size"][value="20"]');
  await page.uncheck("#tx-binary");
  await page.fill("#tx-frames", "2");
  await page.fill("#tx-pause", "0");
  await page.click("#tx-start");
  await expect(page.locator("#tx-estimate")).toContainText("1 settings, 2 frames");
  await expect(page.locator("#tx-status")).toContainText("Done", { timeout: 20_000 });
  await expect(page.locator("#tx-log")).toContainText("fastest 20 B");
  await expect(page.locator("#tx-start")).toBeEnabled();

  const download = page.waitForEvent("download");
  await page.click("#tx-csv");
  let text = "";
  for await (const chunk of await (await download).createReadStream()) text += String(chunk);
  expect(text.trim().split(/\r?\n/)).toHaveLength(3);
});

test("ultrasound: the fallback band listens and sends without touching the audible receiver", async ({ page }) => {
  for (const p of ["ULTRASOUND_NORMAL", "ULTRASOUND_FAST", "ULTRASOUND_FASTEST"]) {
    await expect(page.locator(`input[name="tx-protocol"][value="${p}"]`)).not.toBeChecked(); // opt-in only
  }
  await page.selectOption("#rx-band", "ultrasound");
  await page.click("#rx-start");
  await expect(page.locator("#rx-status")).toContainText("Listening (ultrasound)", { timeout: 15_000 });
  await expect(page.locator("#rx-band")).toBeDisabled();
  // Both bands' modem pairs are now live: ggwave's limit of four, and no more.
  await expect(page.locator("#env-gg")).toContainText("4 instances");
  await page.click("#rx-stop");
  await expect(page.locator("#rx-band")).toBeEnabled();

  await page.click("#tab-send");
  for (const box of await page.locator('input[name="tx-protocol"], input[name="tx-size"]').all()) await box.uncheck();
  await page.check('input[name="tx-protocol"][value="ULTRASOUND_FASTEST"]');
  await page.check('input[name="tx-size"][value="20"]');
  await page.uncheck("#tx-binary");
  await page.fill("#tx-frames", "1");
  await page.fill("#tx-pause", "0");
  await page.click("#tx-start");
  await expect(page.locator("#tx-status")).toContainText("Done", { timeout: 20_000 });
  await expect(page.locator("#tx-log")).toContainText("ultra fastest 20 B");
});
