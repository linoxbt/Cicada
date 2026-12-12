// Builds codec A's preset dictionary and the JSON baseline's dictionary from the corpus
// (SPEC §10 "The dictionary", steps 3-5; the files are listed in corpus/dict-artifacts.ts).
// Held-out programs never feed either dictionary. Prints the sizes the dictionary achieves.
//
//   pnpm dict:build            # write the files (refused if it would change a frozen dictionary)
//   pnpm dict:build --check    # exit 1 if the committed files differ from a fresh build
//   pnpm dict:freeze           # record the current dictionary as frozen under its DICT_ID

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { deflateRaw } from "pako";
import { DICT_ID, FROZEN_FILE, buildArtifacts, freezeConflict, readFrozen, staleFiles } from "./corpus/dict-artifacts";

const { values } = parseArgs({ options: { check: { type: "boolean", default: false }, freeze: { type: "boolean", default: false } } });

const a = buildArtifacts();
const frozen = readFrozen();
const conflict = freezeConflict(frozen, DICT_ID, a.sha256);

if (values.check) {
  const stale = staleFiles(a.files);
  console.log(stale.length ? `dictionary is stale (${stale.join(", ")}): run pnpm dict:build` : `dictionary up to date (${a.sha256.slice(0, 8)})`);
  if (conflict) console.log(conflict);
  process.exit(stale.length || conflict ? 1 : 0);
}

if (conflict) {
  console.error(conflict);
  process.exit(1);
}

for (const [path, content] of a.files) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

if (values.freeze) {
  if (frozen[String(DICT_ID)]) {
    console.log(`dictionary ${DICT_ID} is already frozen as ${a.sha256.slice(0, 8)}…`);
  } else {
    const corpus = `${a.manifest.source}${a.manifest.model ? `, ${a.manifest.model}` : ""}, ${a.programs.length} programs, ${a.heldOut.length} held out`;
    frozen[String(DICT_ID)] = { sha256: a.sha256, frozenAt: new Date().toISOString().slice(0, 10), corpus };
    writeFileSync(FROZEN_FILE, `${JSON.stringify(frozen, null, 2)}\n`);
    console.log(`froze dictionary ${DICT_ID} as ${a.sha256.slice(0, 8)}… (${corpus})`);
  }
}

// How well it does: mean bytes per statement, minified raw versus deflated with the dictionary.
const measure = (set: typeof a.programs) => {
  let raw = 0;
  let coded = 0;
  let n = 0;
  for (const p of set) {
    for (const stmt of p.program.split("\n")) {
      const bytes = new TextEncoder().encode(stmt);
      const z = deflateRaw(bytes, { level: 9, dictionary: a.dict.bytes });
      raw += bytes.length;
      coded += Math.min(z.length, bytes.length);
      n++;
    }
  }
  return { n, raw, coded };
};
const m = measure(a.heldOut.length ? a.heldOut : a.training);
console.log(`dict-v${DICT_ID}: ${a.dict.bytes.length} B (JSON ${a.dict.jsonSection.length} B, programs ${a.dict.programSection.length} B), sha256 ${a.sha256.slice(0, 8)}…`);
console.log(`c1 dictionary: ${a.c1.bytes.length} B from ${a.c1Screens} screens, sha256 ${a.c1Sha.slice(0, 8)}…`);
console.log(`trained on ${a.training.length} programs and ${a.jsonSamples} JSON samples (${a.manifest.source} corpus)`);
console.log(`${a.heldOut.length ? "held-out" : "training (no held-out set)"}: ${m.n} statements, ${m.raw} B minified -> ${m.coded} B codec A (${((100 * m.coded) / m.raw).toFixed(1)}%)`);
