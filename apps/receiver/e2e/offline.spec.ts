// M11 (SPEC §16, PHASES Phase 6): the phone page is an installable app that loads with no
// network. The production build runs under `vite preview`; once its service worker has
// precached the build, the browser goes offline and the page must still load, show the
// Offline badge, and restore the screen and the typed form saved on the last visit.
import { readFileSync } from "node:fs";
import { library } from "@cicada/library";
import { libraryHash } from "@cicada/library/hash";
import { expect, test } from "@playwright/test";
import { type Saved, STORAGE_KEY, save } from "../src/persist";

const FIRST_SCREEN_PROGRAM = readFileSync(new URL("../../../corpus/programs/spec-first-screen.oui", import.meta.url), "utf8");

test("the installed phone page loads in airplane mode and keeps the saved screen", async ({ page, context }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 412, height: 915 });

  // Online, first visit: the service worker installs and takes over the page.
  await page.goto("/phone/?transport=broadcast");
  await expect(page.getByText("Waiting for the laptop")).toBeVisible();
  await page.waitForFunction(async () => {
    const reg = await navigator.serviceWorker.ready;
    return reg.active?.state === "activated" && navigator.serviceWorker.controller !== null;
  }, null, { timeout: 60_000 });
  const manifest = await page.evaluate(async () => {
    const href = document.querySelector<HTMLLinkElement>("link[rel=manifest]")?.href;
    return href ? ((await (await fetch(href)).json()) as { start_url: string; display: string; icons: { sizes: string }[] }) : null;
  });
  expect(manifest).toMatchObject({ start_url: "/phone/", display: "standalone" });
  expect(manifest!.icons.map((i) => i.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));

  // A screen and a half-filled form, as the last visit would have saved them.
  const lib = await libraryHash(library.toJSONSchema());
  let stored = "";
  const saved: Saved = { program: FIRST_SCREEN_PROGRAM, session: 7, library: lib.sha256, formState: { $nm: "Amina Bello" } };
  save({ getItem: () => null, removeItem: () => {}, setItem: (_k, v) => (stored = v) }, saved);
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [STORAGE_KEY, stored] as const);

  // Airplane mode: nothing can reach the network.
  await context.setOffline(true);
  const failed: string[] = [];
  page.on("requestfailed", (r) => failed.push(r.url()));
  await page.goto("/phone/");
  await expect(page.getByText("Offline")).toBeVisible();
  const screen = page.getByTestId("screen");
  await expect(screen.getByRole("button", { name: "Register" })).toBeVisible();
  await expect(screen.getByPlaceholder("Full name")).toHaveValue("Amina Bello");
  // Sound still needs a tap after a reload; the saved screen offers it.
  await expect(page.getByTestId("listen")).toBeVisible();
  await page.getByRole("button", { name: /Details/ }).click();
  await expect(page.locator("dt:text-is('Session') + dd")).toHaveText("7");
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
});
