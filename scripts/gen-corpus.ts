// Generates the codec corpus (SPEC §10 step 1) into corpus/programs/ and corpus/manifest.json.
//
//   pnpm corpus:gen --model <nebius model id>      # the 30 prompts, with the chosen model
//   pnpm corpus:gen --from-spec                    # stand-in: the spec's reference programs
//
// Then run `pnpm corpus:json` and `pnpm dict:build`. Needs NEBIUS_API_KEY (or NEBIUS_MODEL for
// the model) in the environment or .env; the key is never printed.

import { parseArgs } from "node:util";
import { createNebiusClient, nebiusStreamer } from "@cicada/server/model";
import { CORPUS_DIR, type Manifest, writeCorpus } from "./corpus/files";
import { generateCorpus, minifyProgram } from "./corpus/generate";
import { CORPUS_PROMPTS } from "./corpus/prompts";
import { SPEC_PROGRAMS } from "./corpus/spec-programs";

const { values } = parseArgs({
  options: {
    model: { type: "string" },
    "from-spec": { type: "boolean", default: false },
    out: { type: "string", default: CORPUS_DIR },
  },
});

let manifest: Manifest;
const texts = new Map<string, string>();

if (values["from-spec"]) {
  for (const p of SPEC_PROGRAMS) texts.set(p.id, minifyProgram(p.text));
  manifest = {
    source: "spec",
    generatedAt: new Date().toISOString(),
    note: "Stand-in: the spec's hand-written reference programs, not model output. Replace with `pnpm corpus:gen --model <id>` before the Dec 16 dictionary freeze. No programs are held out, so the M5 held-out check cannot run on this corpus.",
    programs: SPEC_PROGRAMS.map((p) => ({ id: p.id, prompt: p.prompt, ...("base" in p ? { base: p.base } : {}), heldOut: false, clean: true })),
  };
} else {
  const model = values.model ?? process.env.NEBIUS_MODEL;
  if (!model) throw new Error("pass --model <id> or set NEBIUS_MODEL (or use --from-spec)");
  const streamer = nebiusStreamer(createNebiusClient());
  const programs = await generateCorpus(streamer, model, CORPUS_PROMPTS, (l) => console.log(l));
  for (const p of programs) texts.set(p.id, p.program);
  const unclean = programs.filter((p) => !p.clean).map((p) => p.id);
  manifest = {
    source: "model",
    model,
    generatedAt: new Date().toISOString(),
    note: `Generated with the server's prompts, temperature 0.2. Held out from the dictionary: ${programs.filter((p) => p.heldOut).map((p) => p.id).join(", ")}.${unclean.length ? ` Not clean after 3 attempts: ${unclean.join(", ")}.` : ""}`,
    programs: programs.map(({ program: _p, cleaned: _c, ...e }) => e),
  };
}

writeCorpus(values.out, manifest, texts);
console.log(`Wrote ${manifest.programs.length} programs (${manifest.source}) to ${values.out}`);
