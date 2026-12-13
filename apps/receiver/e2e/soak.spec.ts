// The Phase 7 exit (SPEC §16 "Demo", PHASES Phase 7): five consecutive full runs of
// docs/DEMO.md with no restart and no crash. One console tab and one phone tab stay open for all
// five; between runs only the console's Reset is pressed, as between takes on the day.
// Run with `pnpm test:soak` (about 25 minutes); `pnpm test:e2e` leaves it out.
import { expect, test } from "@playwright/test";
import { openConsole, openPhone, runDemo, watchErrors } from "./demo";

const RUNS = 5;

test("soak: five consecutive demo runs without a restart", async ({ context }) => {
  test.setTimeout(RUNS * 600_000);
  const con = await context.newPage();
  const phone = await context.newPage();
  const errors = watchErrors([con, phone]);
  await openConsole(con, 0);
  await openPhone(phone, 0);
  const heap = async () =>
    Promise.all([con, phone].map((p) => p.evaluate(() => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0)));

  for (let run = 1; run <= RUNS; run++) {
    const t0 = Date.now();
    if (run > 1) {
      await con.getByRole("button", { name: "Reset" }).click();
      await expect(con.locator(".chip")).toHaveCount(0);
    }
    await runDemo(con, phone);
    const [conHeap, phoneHeap] = await heap();
    console.log(`run ${run}/${RUNS}: ${((Date.now() - t0) / 1000).toFixed(0)} s, heap console ${(conHeap! / 1e6).toFixed(1)} MB, phone ${(phoneHeap! / 1e6).toFixed(1)} MB`);
    expect(errors, `run ${run}`).toEqual([]);
  }
});
