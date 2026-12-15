// Renders the film page frame by frame.
//   node video/render.mjs stills 0.5,12,40      → video/out/stills/<t>.png (checks)
//   node video/render.mjs video [workers]        → video/out/picture.mp4 (no sound)
// Also writes video/out/events.json, the sound events the mixer plays.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const here = new URL(".", import.meta.url).pathname;
const out = join(here, process.env.VIDEO_OUT ?? "out");
const data = {
  cues: JSON.parse(readFileSync(join(out, "cues.json"), "utf8")),
  chirps: JSON.parse(readFileSync(join(out, "sfx/chirps.json"), "utf8")),
  capture: JSON.parse(readFileSync(join(out, "capture/timeline.json"), "utf8")),
};
const FPS = 30;
const total = data.cues.total;
const frames = Math.ceil(total * FPS);
const [mode = "stills", arg = ""] = process.argv.slice(2);

const browser = await chromium.launch({ args: ["--disable-web-security", "--allow-file-access-from-files"] });
async function openPage() {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => console.error("pageerror", e));
  await page.goto(`file://${join(out, "web/index.html")}`);
  const events = await page.evaluate((d) => window.setup(d), data);
  return { page, events };
}

if (mode === "stills") {
  const { page, events } = await openPage();
  writeFileSync(join(out, "events.json"), JSON.stringify(events, null, 1));
  mkdirSync(join(out, "stills"), { recursive: true });
  for (const t of arg.split(",").map(Number)) {
    await page.evaluate((x) => window.render(x), t);
    await page.screenshot({ path: join(out, "stills", `${t.toFixed(2)}.png`) });
    console.log("still", t);
  }
} else {
  const workers = Number(arg || 3);
  const per = Math.ceil(frames / workers);
  const parts = [];
  const started = Date.now();
  let done = 0;
  await Promise.all(
    Array.from({ length: workers }, async (_, w) => {
      const { page, events } = await openPage();
      if (w === 0) writeFileSync(join(out, "events.json"), JSON.stringify(events, null, 1));
      const a = w * per;
      const b = Math.min(frames, a + per);
      const file = join(out, `part-${w}.mp4`);
      parts[w] = file;
      const ff = spawn("ffmpeg", ["-v", "error", "-y", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-", "-c:v", "libx264", "-preset", "slow", "-crf", "15", "-pix_fmt", "yuv420p", "-r", String(FPS), file], { stdio: ["pipe", "inherit", "inherit"] });
      const closed = new Promise((r) => ff.on("close", r));
      for (let i = a; i < b; i++) {
        await page.evaluate((x) => window.render(x), i / FPS);
        const buf = await page.screenshot({ type: "jpeg", quality: 96 });
        if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once("drain", r));
        if (++done % 300 === 0) console.log(`${done}/${frames} frames · ${((Date.now() - started) / 1000).toFixed(0)} s`);
      }
      ff.stdin.end();
      await closed;
    }),
  );
  const list = join(out, "parts.txt");
  writeFileSync(list, parts.map((p) => `file '${p}'`).join("\n"));
  await new Promise((r) => spawn("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", join(out, "picture.mp4")], { stdio: "inherit" }).on("close", r));
  for (const p of parts) rmSync(p);
  console.log(`picture.mp4 · ${frames} frames · ${((Date.now() - started) / 1000).toFixed(0)} s`);
}
await browser.close();
