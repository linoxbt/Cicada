// Prompt options for the system prompt (SPEC §7). Pure data: no React, so the server builds
// prompts from this and the generated spec without loading components.
//
// `tools` is included here, so `pnpm gen`'s system-prompt.txt is exactly the first-turn prompt.
// With tools present, the prompt uses `toolExamples` (A9). Follow-up turns add `editMode: true`.

import type { PromptOptions } from "@openuidev/lang-core";
import { EXAMPLE_FIRST_SCREEN, EXAMPLE_PATCH } from "./examples";
import { TOOL_SPECS } from "./tools";

export const promptOptions = {
  preamble: `You design interfaces for a phone that receives them over a slow audio link
(about 10 bytes per second). Every character costs airtime. Be brief and useful.`,
  additionalRules: [
    "Write root first, then layout statements, then form controls, then data arrays last.",
    "Use short statement names of 2 to 6 characters (hdr, frm, fName, btns).",
    "Keep labels under 4 words. No decorative or explanatory text.",
    "A first screen has at most 12 statements, not counting $variable lines. Tables show at most 5 rows.",
    "Bind every input to a $variable so the phone can react without asking you again.",
    "Use Query and Mutation with the provided tools. Never invent tool names.",
    "In edit mode, output only the statements that change or are new.",
  ],
  toolExamples: [EXAMPLE_FIRST_SCREEN, EXAMPLE_PATCH],
  tools: TOOL_SPECS,
} satisfies PromptOptions;

/** Options for a turn: the first screen, or a follow-up that may only send changed statements. */
export function turnPromptOptions(editMode: boolean): PromptOptions {
  return { ...promptOptions, editMode };
}
