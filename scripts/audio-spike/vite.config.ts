// Serves the audio spike over HTTPS on the LAN (the microphone needs a secure origin, SPEC §11).
//   pnpm spike        → https://<laptop-ip>:5173/audio-spike.html (self-signed: accept the warning once)
//   pnpm spike:build  → dist/audio-spike/ (static files, for HTTPS hosting)
// SPIKE_HTTP=1 serves plain HTTP; only useful on localhost (tests), which browsers treat as secure.

import { fileURLToPath } from "node:url";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { defineConfig } from "vite";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const plainHttp = process.env.SPIKE_HTTP === "1";
const port = Number(process.env.SPIKE_PORT ?? 5173);

export default defineConfig({
  root: here(".."),
  plugins: plainHttp ? [] : [basicSsl()],
  server: { host: true, port, strictPort: true },
  preview: { host: true, port, strictPort: true },
  build: {
    outDir: here("../../dist/audio-spike"),
    emptyOutDir: true,
    target: "es2022",
    // Keep the AudioWorklet as a real file: some browsers refuse data: URLs in audioWorklet.addModule.
    assetsInlineLimit: 0,
    rolldownOptions: { input: here("../audio-spike.html") },
  },
});
