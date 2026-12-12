// Browser tests. The audio spike test feeds Chromium a generated WAV as its microphone
// (scripts/audio-spike/e2e/fixture.ts), so the whole capture → worklet → decode path runs headless.
import { defineConfig, devices } from "@playwright/test";
import { FIXTURE_WAV } from "./scripts/audio-spike/e2e/fixture";

const SPIKE_PORT = 5174;

export default defineConfig({
  testDir: ".",
  testMatch: ["scripts/**/e2e/**/*.spec.ts", "apps/**/e2e/**/*.spec.ts"],
  outputDir: "test-results",
  globalSetup: "./scripts/audio-spike/e2e/global-setup.ts",
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: { trace: "off" },
  projects: [
    {
      name: "chromium-fake-mic",
      use: {
        ...devices["Desktop Chrome"],
        baseURL: `http://localhost:${SPIKE_PORT}`,
        permissions: ["microphone"],
        launchOptions: {
          args: [
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            `--use-file-for-fake-audio-capture=${FIXTURE_WAV}`,
            "--autoplay-policy=no-user-gesture-required",
          ],
        },
      },
    },
  ],
  webServer: {
    command: "pnpm spike",
    url: `http://localhost:${SPIKE_PORT}/audio-spike.html`,
    env: { SPIKE_HTTP: "1", SPIKE_PORT: String(SPIKE_PORT) },
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
