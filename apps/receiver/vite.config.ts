import basicSsl from "@vitejs/plugin-basic-ssl";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The phone page. It talks to nobody over the network: frames come from the transport
// (broadcast between two tabs in Phase 3, the microphone from Phase 4). HTTPS (self-signed)
// because the phone's microphone needs a secure origin on the LAN; CICADA_HTTP=1 turns it off
// for local tests.
// Served under /phone/ so the sender's dev server can proxy it: both tabs then share one
// origin, which BroadcastChannel needs (the two-tab transport of Phase 3).
export default defineConfig({
  base: "/phone/",
  plugins: [react(), ...(process.env.CICADA_HTTP === "1" ? [] : [basicSsl()])],
  server: {
    port: Number(process.env.RECEIVER_PORT) || 5174,
    strictPort: true,
    host: true,
  },
});
