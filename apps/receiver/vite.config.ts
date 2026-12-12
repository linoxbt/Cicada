import basicSsl from "@vitejs/plugin-basic-ssl";
import react from "@vitejs/plugin-react";
import { audioConfigFrom } from "@cicada/transport-audio/config";
import { defineConfig, loadEnv } from "vite";

// The phone page. It talks to nobody over the network: frames come from the microphone (or,
// with ?transport=broadcast, from another tab). HTTPS (self-signed) because the phone's
// microphone needs a secure origin on the LAN; CICADA_HTTP=1 turns it off for local tests.
// Served under /phone/ so the sender's dev server can proxy it: both tabs then share one
// origin, which BroadcastChannel needs.
//
// The phone is offline, so the audio settings are built in: the four CICADA_* values of the
// repository's .env (A12), validated here, and nothing else from it. The URL can override
// them (see optionsFromUrl).
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, "../..", "CICADA_"), ...process.env };
  const audio = audioConfigFrom(env);
  return {
    base: "/phone/",
    plugins: [react(), ...(process.env.CICADA_HTTP === "1" ? [] : [basicSsl()])],
    define: { __CICADA_AUDIO__: JSON.stringify(audio) },
    // Keep the AudioWorklet as a real file: some browsers refuse data: URLs in audioWorklet.addModule.
    build: { assetsInlineLimit: (file: string) => (file.endsWith("capture-worklet.js") ? false : undefined) },
    server: {
      port: Number(process.env.RECEIVER_PORT) || 5174,
      strictPort: true,
      host: true,
    },
  };
});
