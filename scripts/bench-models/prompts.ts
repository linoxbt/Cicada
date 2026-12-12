// The 10 benchmark prompts (SPEC §14). Used to pick the model (Phase 1), and later to build the
// corpus and dictionary (Phase 2) and record replay files (Phase 7).

export const BENCH_PROMPTS = [
  "I'm a flood relief volunteer in Ward 4. Register a household.",
  "Show relief stock at the depot.",
  "Which aid points are open near me for water?",
  "Today's registrations by urgent need, as a chart.",
  "Record a water point as working or broken.",
  "Shelter headcount check-in for tonight.",
  "Confirm a ration pack handover to household H-0042.",
  "Report a blocked road with a short note.",
  "Volunteer shift check-in with my name and ward.",
  "Request a boat pickup for a family of five.",
] as const;

/** Follow-ups for edit-mode patches (SPEC §14); used from Phase 6. */
export const FOLLOW_UP_PROMPTS = ["Add a field for children under five.", "Show the nearest clinics.", "Change the title to Ward 5."] as const;
