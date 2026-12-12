// The 30 corpus prompts (SPEC §10 "The dictionary", step 1): the 10 demo prompts plus 20
// general ones (forms, tables, confirmations, lists and edit-mode patches).
//
// Held out: the 10 general first screens marked `heldOut`. They never feed the dictionary
// and are the only programs the codec benchmark measures (SPEC §10, §16 M5), so the
// numbers show how the dictionary does on screens it has not seen. Every demo prompt trains
// the dictionary, because those are the screens the demo sends.

import { BENCH_PROMPTS, FOLLOW_UP_PROMPTS } from "../bench-models/prompts";

export interface CorpusPrompt {
  /** File stem in corpus/programs/, also the stable id. */
  id: string;
  prompt: string;
  /** For an edit-mode patch: the id of the program it edits. */
  base?: string;
  heldOut: boolean;
}

const GENERAL = [
  "Sign-up form for new volunteers with name, phone and skills.",
  "Table of today's food distribution by site.",
  "Ask me to confirm before deleting a household record.",
  "Checklist of supplies to load on the truck.",
  "Feedback form rating today's distribution from 1 to 5.",
  "Show water sachets and rice bags in stock as a bar chart.",
  "Tabs for open, in-progress and closed requests.",
  "Missing person report with name, age and last seen place.",
  "List of open shelters with capacity.",
  "Medical triage intake: name, age, symptoms and urgency.",
  "Book a slot at the water tank for a household.",
  "Damage assessment for a house: roof, walls and flood depth.",
  "Daily volunteer roster table with shift times.",
  "Lost and found item report with a short description.",
  "Generator fuel request with litres and location.",
] as const;

const pad = (n: number) => String(n).padStart(2, "0");

export const CORPUS_PROMPTS: readonly CorpusPrompt[] = [
  ...BENCH_PROMPTS.map((prompt, i) => ({ id: `demo-${pad(i + 1)}`, prompt, heldOut: false })),
  ...GENERAL.map((prompt, i) => ({ id: `gen-${pad(i + 1)}`, prompt, heldOut: i >= 5 })),
  ...FOLLOW_UP_PROMPTS.map((prompt, i) => ({ id: `patch-${pad(i + 1)}`, prompt, base: "demo-01", heldOut: false })),
  { id: "patch-04", prompt: "Also show the stock as a bar chart.", base: "demo-02", heldOut: false },
  { id: "patch-05", prompt: "Add a field for languages spoken.", base: "gen-01", heldOut: false },
];
