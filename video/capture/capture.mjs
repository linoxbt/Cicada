// Captures the live Cicada app for the demo video: the whole demo script (docs/DEMO.md) on the
// console and the phone, two tabs over the broadcast transport, as timestamped screenshots.
// Usage: node video/capture/capture.mjs [baseUrl] [outDir]
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const BASE = process.argv[2] ?? "https://cicada-pi.vercel.app";
const OUT = process.argv[3] ?? new URL("../out/capture/", import.meta.url).pathname;
mkdirSync(`${OUT}/con`, { recursive: true });
mkdirSync(`${OUT}/phone`, { recursive: true });
mkdirSync(`${OUT}/still`, { recursive: true });

const t0 = Date.now();
const now = () => (Date.now() - t0) / 1000;
const events = [];
const mark = (name) => {
  events.push({ t: now(), name });
  console.log(`${now().toFixed(1)}s ${name}`);
};

const browser = await chromium.launch();
const context = await browser.newContext({ deviceScaleFactor: 2, viewport: { width: 1600, height: 1000 } });
const con = await context.newPage();
const phoneCtx = context;
const phone = await phoneCtx.newPage();
await phone.setViewportSize({ width: 412, height: 915 });

// Stills of the idle phone (the sound transport shows the "Start listening" screen).
await phone.goto(`${BASE}/phone/?transport=sound`);
await phone.waitForTimeout(2500);
await phone.screenshot({ path: `${OUT}/still/phone-listen.png` });

await con.goto(`${BASE}/`);
await con.getByLabel("Transport").selectOption("broadcast");
await con.getByLabel("Loss").fill("0");
await con.getByLabel("Duplicate").fill("0");
await con.getByRole("button", { name: "Reset" }).click();
await phone.goto(`${BASE}/phone/?transport=broadcast&loss=0`);
await phone.getByText("Waiting for the laptop").waitFor();
await phone.waitForTimeout(1500);
await phone.screenshot({ path: `${OUT}/still/phone-waiting.png` });
await con.screenshot({ path: `${OUT}/still/console-empty.png` });

// Continuous capture of both pages while the script runs.
let running = true;
const shots = { con: [], phone: [] };
async function loop(page, key, everyMs, type) {
  let i = 0;
  while (running) {
    const start = Date.now();
    const file = `${key}/${String(i++).padStart(5, "0")}.${type}`;
    try {
      await page.screenshot({ path: `${OUT}/${file}`, type, ...(type === "jpeg" ? { quality: 90 } : {}) });
      shots[key].push({ t: (start - t0) / 1000, file });
    } catch {}
    const wait = everyMs - (Date.now() - start);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
}
const allAcked = () => {
  const chips = [...document.querySelectorAll(".chip")];
  return chips.length > 0 && chips.every((c) => c.classList.contains("acked"));
};
const loops = [loop(con, "con", 700, "jpeg"), loop(phone, "phone", 350, "png")];

try {
  const screen = phone.getByTestId("screen");
  mark("prompt");
  await con.getByLabel("Prompt").fill("");
  await con.getByLabel("Prompt").pressSequentially("I'm a flood relief volunteer in Ward 4. Register a household.", { delay: 35 });
  await con.waitForTimeout(600);
  mark("send1");
  await con.getByRole("button", { name: "Send" }).click();
  await screen.getByText("Register household").waitFor({ timeout: 90_000 });
  mark("header");
  await con.waitForFunction(allAcked, null, { timeout: 180_000 });
  mark("first-done");
  await phone.waitForTimeout(1500);
  await con.screenshot({ path: `${OUT}/still/console-first.png` });
  await phone.screenshot({ path: `${OUT}/still/phone-first.png` });

  mark("typing");
  await screen.getByPlaceholder("Full name").click();
  await screen.getByPlaceholder("Full name").pressSequentially("Amina Bello", { delay: 90 });
  await screen.getByPlaceholder("080").click();
  await screen.getByPlaceholder("080").fill("");
  await screen.getByPlaceholder("080").pressSequentially("08031234567", { delay: 80 });
  await screen.getByRole("combobox").first().click();
  await phone.waitForTimeout(700);
  await phone.getByRole("option", { name: "5+" }).click();
  await phone.waitForTimeout(500);
  await screen.getByRole("combobox").nth(1).click();
  await phone.waitForTimeout(700);
  await phone.getByRole("option", { name: "Water" }).click();
  await phone.waitForTimeout(1500);
  mark("typed");
  await phone.screenshot({ path: `${OUT}/still/phone-filled.png` });

  mark("register");
  await screen.getByRole("button", { name: "Register" }).click();
  await screen.getByText("Packs: 3").waitFor({ timeout: 90_000 });
  mark("registered");
  await phone.waitForTimeout(1000);
  await phone.screenshot({ path: `${OUT}/still/phone-registered.png` });
  await screen.getByRole("cell", { name: "Market Road Aid Point" }).waitFor({ timeout: 180_000 });
  mark("clinics");
  await con.waitForFunction(allAcked, null, { timeout: 90_000 });
  mark("clinics-done");
  await phone.waitForTimeout(1500);
  await phone.screenshot({ path: `${OUT}/still/phone-clinics.png`, fullPage: true });
  await con.screenshot({ path: `${OUT}/still/console-clinics.png` });

  await con.getByLabel("Lose statement").fill("fCh").catch(() => {});
  await con.getByRole("button", { name: "Arm" }).click();
  await con.getByLabel("Prompt").fill("");
  await con.getByLabel("Prompt").pressSequentially("Add a field for children under five", { delay: 35 });
  await con.waitForTimeout(500);
  mark("send3");
  await con.getByRole("button", { name: "Send" }).click();
  await phone.getByTestId("status").filter({ hasText: "Waiting for 1 card" }).waitFor({ timeout: 180_000 }).then(() => mark("waiting-card")).catch(() => mark("no-waiting-seen"));
  await screen.getByText("Children under 5").waitFor({ timeout: 180_000 });
  mark("children");
  await con.waitForFunction(allAcked, null, { timeout: 90_000 });
  mark("all-done");
  await phone.waitForTimeout(1500);
  await phone.screenshot({ path: `${OUT}/still/phone-children.png`, fullPage: true });
  await con.screenshot({ path: `${OUT}/still/console-final.png` });
  const sheet = phone.getByRole("button", { name: /Details/ });
  await sheet.click();
  await phone.waitForTimeout(1200);
  await phone.screenshot({ path: `${OUT}/still/phone-details.png` });
  mark("end");
} finally {
  running = false;
  await Promise.all(loops);
  writeFileSync(`${OUT}/timeline.json`, JSON.stringify({ base: BASE, events, shots }, null, 1));
  await browser.close();
}
