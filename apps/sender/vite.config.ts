import basicSsl from "@vitejs/plugin-basic-ssl";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The console reaches the agent server through /api, proxied to 127.0.0.1:8787, so the
// browser never needs CORS and the API key never leaves the server. HTTPS (self-signed) is
// on because the microphone needs a secure origin on the LAN (Phase 4); CICADA_HTTP=1 turns
// it off for local tests.
export default defineConfig({
  plugins: [react(), ...(process.env.CICADA_HTTP === "1" ? [] : [basicSsl()])],
  server: {
    port: Number(process.env.SENDER_PORT) || 5173,
    strictPort: true,
    host: true,
    proxy: { "/api": { target: `http://127.0.0.1:${process.env.PORT || 8787}`, changeOrigin: false } },
  },
});
