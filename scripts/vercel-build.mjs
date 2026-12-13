// pnpm vercel:build: assembles the hosted Cicada as Vercel Build Output (v3) in .vercel/output.
//
//   /           the laptop console (apps/sender)
//   /phone/     the phone app, an installable offline PWA (apps/receiver)
//   /api/*      the agent server, one Node function bundled from apps/server/src/vercel.ts
//
// Everything is on one origin, as with the local dev servers, so the console's broadcast
// transport, the phone's service worker scope and the /api calls all work unchanged.
// `pnpm vercel:deploy` runs this, then `vercel deploy --prebuilt --prod`.
//
// Secrets are not part of the build: NEBIUS_API_KEY is set in the Vercel project's environment
// variables and read by the function at runtime. Only the four CICADA_* audio values are baked
// into the phone build (SPEC §17).

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

const out = ".vercel/output";
const fn = `${out}/functions/api.func`;

function run(cmd, args) {
  execFileSync(cmd, args, { stdio: "inherit", env: { ...process.env, CICADA_HTTP: "1" } });
}

rmSync(out, { recursive: true, force: true });

// Static apps.
run("pnpm", ["--filter", "@cicada/sender", "build"]);
run("pnpm", ["--filter", "@cicada/receiver", "build"]);
cpSync("apps/sender/dist", `${out}/static`, { recursive: true });
cpSync("apps/receiver/dist", `${out}/static/phone`, { recursive: true });

// The agent server: one ESM bundle, plus the recordings it replays from.
mkdirSync(fn, { recursive: true });
await build({
  entryPoints: ["apps/server/src/vercel.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: `${fn}/index.mjs`,
  // Some dependencies are CommonJS and call require(); give the ESM bundle one.
  banner: { js: "import { createRequire as __cicadaRequire } from 'node:module'; const require = __cicadaRequire(import.meta.url);" },
  legalComments: "none",
  logLevel: "info",
});
cpSync("corpus/replay", `${fn}/replay`, { recursive: true });
writeFileSync(`${fn}/package.json`, JSON.stringify({ type: "module" }) + "\n");
writeFileSync(
  `${fn}/.vc-config.json`,
  JSON.stringify(
    {
      runtime: "nodejs22.x",
      handler: "index.mjs",
      launcherType: "Nodejs",
      shouldAddHelpers: false,
      // /api/turn streams the model's answer as server-sent events.
      supportsResponseStreaming: true,
      maxDuration: 120,
    },
    null,
    2,
  ) + "\n",
);

writeFileSync(
  `${out}/config.json`,
  JSON.stringify(
    {
      version: 3,
      routes: [
        // The service worker must be re-checked on every visit, or an old phone build lingers.
        { src: "^/phone/sw\\.js$", headers: { "cache-control": "public, max-age=0, must-revalidate" }, continue: true },
        { src: "^/api(?:/.*)?$", dest: "/api" },
        { handle: "filesystem" },
        { src: "^/phone(?:/.*)?$", dest: "/phone/index.html" },
        { src: "^/.*$", dest: "/index.html" },
      ],
    },
    null,
    2,
  ) + "\n",
);

console.log(`\nVercel output ready in ${out}`);
