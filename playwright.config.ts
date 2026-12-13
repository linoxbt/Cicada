// Browser tests. The audio spike test feeds Chromium a generated WAV as its microphone
// (scripts/audio-spike/e2e/fixture.ts), so the whole capture → worklet → decode path runs headless.
import { defineConfig, devices } from "@playwright/test";
import { SOUND_WAV } from "./apps/receiver/e2e/sound-fixture";
import { FIXTURE_WAV } from "./scripts/audio-spike/e2e/fixture";

const SPIKE_PORT = 5174;

// Gate B (apps/receiver/e2e): replay server, receiver and sender dev servers on their own
// ports, plain HTTP. The phone is served through the sender's origin (/phone/).
const GATE_B = { server: 8797, sender: 5193, receiver: 5194 };
// M11: the phone's production build with its service worker, under `vite preview`.
const PWA_PORT = 5195;
const gateBEnv = {
  CICADA_HTTP: "1",
  PORT: String(GATE_B.server),
  SENDER_PORT: String(GATE_B.sender),
  RECEIVER_PORT: String(GATE_B.receiver),
};

export default defineConfig({
  testDir: ".",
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
      testMatch: ["scripts/**/e2e/**/*.spec.ts"],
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
    {
      name: "gate-b",
      testMatch: ["apps/**/e2e/**/*.spec.ts"],
      testIgnore: ["**/sound.spec.ts", "**/offline.spec.ts", "**/soak.spec.ts"],
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${GATE_B.sender}` },
    },
    {
      // Phase 7 exit: five demo runs in a row. Only with --project soak (pnpm test:soak).
      name: "soak",
      testMatch: ["apps/receiver/e2e/soak.spec.ts"],
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${GATE_B.sender}` },
    },
    {
      // The phone page on its own server, hearing the first screen through a fake microphone.
      name: "phone-sound",
      testMatch: ["apps/receiver/e2e/sound.spec.ts"],
      use: {
        ...devices["Desktop Chrome"],
        baseURL: `http://localhost:${GATE_B.receiver}`,
        permissions: ["microphone"],
        launchOptions: {
          args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${SOUND_WAV}`],
        },
      },
    },
    {
      name: "pwa",
      testMatch: ["apps/receiver/e2e/offline.spec.ts"],
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${PWA_PORT}`, serviceWorkers: "allow" },
    },
  ],
  webServer: [
    {
      command: "pnpm spike",
      url: `http://localhost:${SPIKE_PORT}/audio-spike.html`,
      env: { SPIKE_HTTP: "1", SPIKE_PORT: String(SPIKE_PORT) },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm server:replay",
      url: `http://127.0.0.1:${GATE_B.server}/api/health`,
      env: gateBEnv,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm receiver",
      url: `http://localhost:${GATE_B.receiver}/phone/`,
      env: gateBEnv,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm sender",
      url: `http://localhost:${GATE_B.sender}/phone/`,
      env: gateBEnv,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm receiver:preview",
      url: `http://localhost:${PWA_PORT}/phone/`,
      env: { CICADA_HTTP: "1", RECEIVER_PREVIEW_PORT: String(PWA_PORT) },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
