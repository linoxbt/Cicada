// pnpm dev / pnpm dev:replay: the agent server, the console and the phone app in one terminal.
// Each line is prefixed with the app it came from; Ctrl-C (or any app exiting) stops all three.
// `--replay` runs the server's recorded demo instead of the model (DEMO_REPLAY=1).

import { spawn } from "node:child_process";

const replay = process.argv.includes("--replay");
const apps = [
  { name: "server", filter: "@cicada/server", script: replay ? "replay" : "dev", colour: 36 },
  { name: "console", filter: "@cicada/sender", script: "dev", colour: 33 },
  { name: "phone", filter: "@cicada/receiver", script: "dev", colour: 35 },
];

const children = [];
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const c of children) if (c.exitCode === null) c.kill("SIGTERM");
  setTimeout(() => process.exit(code), 500).unref();
}

for (const app of apps) {
  const child = spawn("pnpm", ["--filter", app.filter, "run", app.script], {
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
  });
  const tag = `\x1b[${app.colour}m${app.name.padEnd(7)}\x1b[0m │ `;
  for (const stream of [child.stdout, child.stderr]) {
    let rest = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) process.stdout.write(tag + line + "\n");
    });
  }
  child.on("exit", (code) => {
    process.stdout.write(`${tag}exited (${code ?? "signal"})\n`);
    stop(code ?? 1);
  });
  children.push(child);
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
