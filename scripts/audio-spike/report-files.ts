// Loads a folder of spike CSVs for the report (Node only).

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CsvError, csvKind, parseCsv, readSent, readSummary, type CsvKind, type ReceivedRow, type SentSetting } from "./report";

export interface LoadedDir {
  files: { name: string; kind: CsvKind }[];
  received: ReceivedRow[];
  sent: SentSetting[];
  /** Unreadable files or rows; the report refuses to run while any exist. */
  problems: string[];
}

export function loadDir(dir: string): LoadedDir {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.toLowerCase().endsWith(".csv")).sort();
  } catch {
    names = [];
  }
  const out: LoadedDir = { files: [], received: [], sent: [], problems: [] };
  for (const name of names) {
    try {
      const rows = parseCsv(readFileSync(join(dir, name), "utf8"));
      const kind = csvKind(rows);
      out.files.push({ name, kind });
      if (kind === "summary") out.received.push(...readSummary(name, rows));
      else if (kind === "sent") out.sent.push(...readSent(name, rows));
    } catch (err) {
      out.problems.push(err instanceof CsvError ? err.message : `${name}: ${(err as Error).message}`);
    }
  }
  return out;
}
