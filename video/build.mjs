// Bundles the film page into video/out/web: the scenes, the brand fonts and the isoline painter.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { build } from "esbuild";

const here = new URL(".", import.meta.url).pathname;
const out = join(here, process.env.VIDEO_OUT ?? "out", "web");
mkdirSync(join(out, "fonts"), { recursive: true });
const require = createRequire(join(here, "../packages/look/package.json"));
const font = (pkg, file) => join(dirname(require.resolve(`${pkg}/package.json`)), "files", file);
copyFileSync(font("@fontsource-variable/inter", "inter-latin-wght-normal.woff2"), join(out, "fonts/inter.woff2"));
copyFileSync(font("@fontsource-variable/geist-mono", "geist-mono-latin-wght-normal.woff2"), join(out, "fonts/geist-mono.woff2"));
for (const f of ["index.html", "style.css"]) copyFileSync(join(here, "scenes", f), join(out, f));
await build({ entryPoints: [join(here, "scenes/main.js")], bundle: true, format: "iife", outfile: join(out, "main.js"), target: "chrome120", logLevel: "warning" });
console.log("built", out);
