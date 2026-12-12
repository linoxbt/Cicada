// pnpm spike:report [dir=docs/bench] [--room quiet] [--dry-run]
// Reads every CSV in the folder, prints the Gate A report, and writes it into
// docs/BENCHMARKS.md §3 between the spike:report markers (unless --dry-run).

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { CsvError, csvKind, decide, parseCsv, pool, readSent, readSummary, renderReport, spliceReport, type CsvKind, type ReceivedRow, type SentSetting } from "./report";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value`);
  args.splice(i, 2);
  return v;
};
const dryRun = args.includes("--dry-run");
if (dryRun) args.splice(args.indexOf("--dry-run"), 1);
const room = flag("--room") ?? "quiet";
const root = resolve(import.meta.dirname, "../..");
const dir = resolve(root, args[0] ?? "docs/bench");
const docPath = join(root, "docs/BENCHMARKS.md");

let names: string[];
try {
  names = readdirSync(dir).filter((n) => n.toLowerCase().endsWith(".csv")).sort();
} catch {
  names = [];
}

const files: { name: string; kind: CsvKind }[] = [];
const received: ReceivedRow[] = [];
const sent: SentSetting[] = [];
const problems: string[] = [];
for (const name of names) {
  try {
    const rows = parseCsv(readFileSync(join(dir, name), "utf8"));
    const kind = csvKind(rows);
    files.push({ name, kind });
    if (kind === "summary") received.push(...readSummary(name, rows));
    else if (kind === "sent") sent.push(...readSent(name, rows));
  } catch (err) {
    problems.push(err instanceof CsvError ? err.message : `${name}: ${(err as Error).message}`);
  }
}

for (const f of files) console.log(`${f.kind.padEnd(7)} ${f.name}`);
if (problems.length) {
  console.error(`\nUnreadable input, nothing written:\n${problems.map((p) => `  ${p}`).join("\n")}`);
  process.exit(1);
}
if (!received.length) {
  console.error(`\nNo phone summary CSVs in ${dir}. Run the over-the-air sweep first (docs/BENCHMARKS.md §3).`);
  process.exit(1);
}

const pooled = pool(received, sent);
const verdict = decide(pooled.rows, room);
const rel = relative(root, dir);
const dirLabel = rel && !rel.startsWith("..") ? `${rel}/` : `${dir}/`;
const report = renderReport({ files, pooled, verdict, room, dirLabel, date: new Date().toISOString().slice(0, 10) });
console.log(`\n${report}\n`);
if (!dryRun) {
  writeFileSync(docPath, spliceReport(readFileSync(docPath, "utf8"), report));
  console.log(`Written to ${docPath}`);
}
process.exit(verdict.pass ? 0 : 2);
