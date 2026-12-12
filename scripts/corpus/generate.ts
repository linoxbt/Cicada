// Corpus generation core (SPEC §10 step 1), separate from the CLI so tests can drive it with a
// fake model. Each prompt is sent exactly as the server will send it: the first-turn system
// prompt for a full screen; for a patch, the edit-mode prompt with the base turn in history
// (SPEC §8 turn handling). Answers are cleaned and validated like the server's, retried up to
// three times until clean, then stored as minified statements, one per line.

import { MAX_TOKENS, complete, type ChatStreamer } from "@cicada/server/model";
import { cleanProgram, systemPrompt } from "@cicada/server/prompt";
import { checkProgram } from "@cicada/server/validate";
import { minify, splitStatements } from "@cicada/protocol";
import { mergeStatements } from "@openuidev/lang-core";
import type { CorpusPrompt } from "./prompts";

export interface CorpusProgram {
  id: string;
  prompt: string;
  base?: string;
  heldOut: boolean;
  /** Minified statements, one per line: what goes on the wire. */
  program: string;
  /** The program as the model wrote it, cleaned: what the assistant turn stores. */
  cleaned: string;
  clean: boolean;
  attempts: number;
  tokensOut: number | null;
  ms: number;
}

export const MAX_ATTEMPTS = 3;

export function minifyProgram(cleaned: string): string {
  return splitStatements(cleaned).map((s) => minify(s.text)).join("\n");
}

/** Generates every prompt in order; a patch is generated after the program it edits. */
export async function generateCorpus(
  streamer: ChatStreamer,
  model: string,
  prompts: readonly CorpusPrompt[],
  log: (line: string) => void = () => {},
): Promise<CorpusProgram[]> {
  const done = new Map<string, CorpusProgram>();
  for (const p of prompts) {
    const base = p.base === undefined ? undefined : done.get(p.base);
    if (p.base !== undefined && !base) throw new Error(`${p.id}: base ${p.base} must come earlier in the list`);
    const messages = base
      ? [
          { role: "user" as const, content: base.prompt },
          { role: "assistant" as const, content: base.cleaned },
          { role: "user" as const, content: p.prompt },
        ]
      : [{ role: "user" as const, content: p.prompt }];
    const req = { model, system: systemPrompt(base !== undefined), messages, maxTokens: base ? MAX_TOKENS.patch : MAX_TOKENS.full };
    let result: CorpusProgram | null = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const r = await complete(streamer, req);
      const cleaned = cleanProgram(r.text);
      const full = base ? mergeStatements(base.cleaned, cleaned) : cleaned;
      const clean = cleaned !== "" && checkProgram(full).clean;
      result = {
        id: p.id,
        prompt: p.prompt,
        ...(p.base === undefined ? {} : { base: p.base }),
        heldOut: p.heldOut,
        program: minifyProgram(cleaned),
        cleaned,
        clean,
        attempts: attempt,
        tokensOut: r.tokensOut,
        ms: Math.round(r.ms),
      };
      log(`${p.id} attempt ${attempt}: ${clean ? "clean" : "not clean"}, ${result.program.length} B minified`);
      if (clean) break;
    }
    done.set(p.id, result!);
  }
  return [...done.values()];
}
