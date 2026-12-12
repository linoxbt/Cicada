// The spec's own reference programs (SPEC §7 Examples 1 and 2, §14 children-under-five
// patch), all of which parse with zero errors. They stand in for the corpus until the model
// corpus is generated, so codec A and its tests work before Nebius credits exist. They are
// written by hand, not by the model, and the manifest says so.

import { EXAMPLE_FIRST_SCREEN, EXAMPLE_PATCH } from "@cicada/library/examples";

export const CHILDREN_PATCH = `$ch = "0"
fCh = FormControl("Children under 5", Input("ch", "0", "number", null, $ch))
frm = Form("reg", btns, [fNm, fPh, fSz, fCh, fNd])`;

export const SPEC_PROGRAMS = [
  { id: "spec-first-screen", prompt: "I'm a flood relief volunteer in Ward 4. Register a household.", text: EXAMPLE_FIRST_SCREEN },
  { id: "spec-clinics-patch", prompt: "Show the nearest clinics.", base: "spec-first-screen", text: EXAMPLE_PATCH },
  { id: "spec-children-patch", prompt: "Add a field for children under five.", base: "spec-first-screen", text: CHILDREN_PATCH },
] as const;
