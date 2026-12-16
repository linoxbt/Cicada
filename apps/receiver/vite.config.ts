import basicSsl from "@vitejs/plugin-basic-ssl";
import react from "@vitejs/plugin-react";
import { audioConfigFrom } from "@cicada/transport-audio/config";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// The phone page. It talks to nobody over the network: frames come from the microphone (or,
// with ?transport=broadcast, from another tab). HTTPS (self-signed) because the phone's
// microphone needs a secure origin on the LAN; CICADA_HTTP=1 turns it off for local tests.
// Served under /phone/ so the sender's dev server can proxy it: both tabs then share one
// origin, which BroadcastChannel needs.
//
// The phone is offline, so the audio settings are built in: the four CICADA_* values of the
// repository's .env (A12), validated here, and nothing else from it. The URL can override
// them (see optionsFromUrl).
/**
 * Same-origin only. ggwave's Emscripten bindings build named functions with `new Function`
 * when they load, hence unsafe-eval; WebAssembly needs wasm-unsafe-eval; React and OpenUI set
 * inline styles. Remote scripts, images and inline scripts stay blocked.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "worker-src 'self' blob:",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, "../..", "CICADA_"), ...process.env };
  const audio = audioConfigFrom(env);
  return {
    base: "/phone/",
    plugins: [
      react(),
      ...(process.env.CICADA_HTTP === "1" ? [] : [basicSsl()]),
      // M11: an installable app that loads in airplane mode. The service worker precaches the
      // whole build (ggwave's WebAssembly is inside the JS bundle, the AudioWorklet is its own
      // file), and serves index.html for any page under /phone/. Production builds only.
      // Production pages get a strict Content-Security-Policy: model-written screens may hold
      // markdown, and nothing in them may load a remote image or script (the dev server's
      // inline preamble is why it is build-only).
      {
        name: "cicada-csp",
        apply: "build",
        transformIndexHtml: (html: string) =>
          html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
      },
      VitePWA({
        // A new version waits until the app is next opened: no reload in the middle of a demo.
        registerType: "prompt",
        injectRegister: "script",
        includeAssets: ["apple-touch-icon.png"],
        manifest: {
          name: "Cicada",
          short_name: "Cicada",
          description: "Receives AI-made screens from a laptop over sound, with no network.",
          id: "/phone/",
          start_url: "/phone/",
          scope: "/phone/",
          display: "standalone",
          orientation: "portrait",
          background_color: "#090b10",
          theme_color: "#090b10",
          icons: [
            { src: "icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "icon-512.png", sizes: "512x512", type: "image/png" },
            { src: "icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          ],
        },
        workbox: {
          globPatterns: ["**/*.{js,css,html,png,svg,woff2}"],
          navigateFallback: "/phone/index.html",
          // The bundle carries React, OpenUI and ggwave: larger than workbox's 2 MiB default.
          maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
          cleanupOutdatedCaches: true,
        },
      }),
    ],
    define: { __CICADA_AUDIO__: JSON.stringify(audio) },
    // Keep the AudioWorklet as a real file: some browsers refuse data: URLs in audioWorklet.addModule.
    build: { assetsInlineLimit: (file: string) => (file.endsWith("capture-worklet.js") ? false : undefined) },
    server: {
      port: Number(process.env.RECEIVER_PORT) || 5174,
      strictPort: true,
      host: true,
    },
    // `pnpm receiver:preview`: the production build with its service worker (M11).
    preview: {
      port: Number(process.env.RECEIVER_PREVIEW_PORT) || 4174,
      strictPort: true,
      host: true,
    },
  };
});
