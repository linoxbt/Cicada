import basicSsl from "@vitejs/plugin-basic-ssl";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The console reaches the agent server through /api, proxied to 127.0.0.1:8787, so the
// browser never needs CORS and the API key never leaves the server. HTTPS (self-signed) is
// on because the microphone needs a secure origin on the LAN (Phase 4); CICADA_HTTP=1 turns
// it off for local tests.
//
// /phone/ is the receiver's dev server (pnpm receiver), proxied so the phone tab shares this
// origin: the broadcast transport (two tabs, Phase 3) only connects same-origin pages.
const http = process.env.CICADA_HTTP === "1";
const receiver = `${http ? "http" : "https"}://127.0.0.1:${process.env.RECEIVER_PORT || 5174}`;

export default defineConfig({
  plugins: [react(), ...(http ? [] : [basicSsl()])],
  // Keep the AudioWorklet as a real file: some browsers refuse data: URLs in audioWorklet.addModule.
  build: { assetsInlineLimit: (file: string) => (file.endsWith("capture-worklet.js") ? false : undefined) },
  server: {
    port: Number(process.env.SENDER_PORT) || 5173,
    strictPort: true,
    host: true,
    proxy: {
      // xfwd: the server sees who is calling (the hub lets the laptop's side in only from the laptop).
      "/api": { target: `http://127.0.0.1:${process.env.PORT || 8787}`, ws: true, changeOrigin: false, xfwd: true },
      "/phone": { target: receiver, ws: true, secure: false, changeOrigin: false },
    },
  },
});
