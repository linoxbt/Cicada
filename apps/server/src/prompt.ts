// System prompts and model-output cleaning (SPEC §7 "Building the prompt", §8 steps 2 and 5).
// React-free: the prompt comes from the generated spec plus the pure prompt options, which a
// library test proves is identical to what the React library itself would generate.

import { turnPromptOptions } from "@cicada/library/prompt-options";
import spec from "@cicada/library/spec" with { type: "json" };
import { generateSystemPrompt, type LibrarySpec } from "@openuidev/lang-core";

export const librarySpec = spec as LibrarySpec;

const prompts = new Map<boolean, string>();

/** The system prompt for a full first screen (`editMode` false) or a follow-up patch (true). */
export function systemPrompt(editMode: boolean): string {
  let p = prompts.get(editMode);
  if (p === undefined) {
    p = generateSystemPrompt({ library: librarySpec, promptOptions: turnPromptOptions(editMode) });
    prompts.set(editMode, p);
  }
  return p;
}

const STATEMENT_START = /^\$?[A-Za-z_][A-Za-z0-9_]*\s*=/;

/**
 * Cleans raw model output into an OpenUI Lang program: drops code fences and any line that does
 * not start a statement (`name =` or `$name =`), and trims whitespace (SPEC §8 step 5).
 * Statements are one per line in OpenUI Lang, so line filtering cannot cut one in half.
 */
export function cleanProgram(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => STATEMENT_START.test(line))
    .join("\n");
}
