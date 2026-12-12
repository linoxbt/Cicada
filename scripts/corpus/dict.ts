// Preset dictionary builder for codec A (SPEC §10 "The dictionary", steps 3 and 4).
//
// Deflate can copy any run of 3 to 258 bytes from the 32 KB before it, and a preset
// dictionary is simply bytes placed in front of the data. So the dictionary should hold the
// substrings that recur across programs, and the ones used most should sit at its end,
// where match distances are shortest and cheapest to code.
//
// For each section (JSON samples, then programs):
// 1. Count every substring of 4 to 40 bytes, and how many documents it appears in.
// 2. Keep those found in at least 2 documents (so one program's quirks don't take space),
//    scored by occurrences x (length - 3): roughly the bytes a match saves over literals.
// 3. Greedily take the best scores. A candidate already inside a chosen string adds
//    nothing and is skipped; a chosen string inside a new, better candidate is dropped.
//    Overlapping windows of one long repeat (the same text shifted by a few bytes) are
//    near-duplicates: a candidate whose 8-byte pieces are mostly in the dictionary already
//    is skipped too, so the budget buys distinct text.
// 4. Stop at the section's byte budget, and write the chosen strings lowest score first.
//
// Everything is deterministic (ties break on the string), so the same corpus always gives
// the same bytes and the same dictionary hash.

export interface DictOptions {
  maxBytes: number;
  jsonMaxBytes: number;
  minLen: number;
  maxLen: number;
  minDocs: number;
}

export const DEFAULT_DICT_OPTIONS: DictOptions = { maxBytes: 8192, jsonMaxBytes: 1024, minLen: 4, maxLen: 40, minDocs: 2 };

/** Candidates considered for greedy selection, after scoring: bounds the work. */
const MAX_CANDIDATES = 20_000;
/** Piece length for the near-duplicate test, and the share of known pieces that rejects. */
const GRAM = 8;
const MAX_KNOWN_SHARE = 0.5;

function grams(s: string): string[] {
  const out: string[] = [];
  for (let i = 0; i + GRAM <= s.length; i++) out.push(s.slice(i, i + GRAM));
  return out;
}

interface Candidate {
  s: string;
  count: number;
  score: number;
}

const utf8 = (s: string) => new TextEncoder().encode(s).length;

export function candidates(docs: readonly string[], opts: DictOptions = DEFAULT_DICT_OPTIONS): Candidate[] {
  const stats = new Map<string, { count: number; docs: number; lastDoc: number }>();
  docs.forEach((doc, d) => {
    for (let i = 0; i < doc.length; i++) {
      for (let len = opts.minLen; len <= opts.maxLen && i + len <= doc.length; len++) {
        const s = doc.slice(i, i + len);
        const e = stats.get(s);
        if (!e) stats.set(s, { count: 1, docs: 1, lastDoc: d });
        else {
          e.count++;
          if (e.lastDoc !== d) {
            e.docs++;
            e.lastDoc = d;
          }
        }
      }
    }
  });
  const out: Candidate[] = [];
  for (const [s, e] of stats) {
    if (e.docs >= opts.minDocs) out.push({ s, count: e.count, score: e.count * (utf8(s) - 3) });
  }
  out.sort((a, b) => b.score - a.score || (a.s < b.s ? -1 : a.s > b.s ? 1 : 0));
  return out.slice(0, MAX_CANDIDATES);
}

/** Chooses strings for one section within `budget` bytes; returns them lowest score first. */
export function selectSection(docs: readonly string[], budget: number, opts: DictOptions = DEFAULT_DICT_OPTIONS): string[] {
  let chosen: Candidate[] = [];
  let used = 0;
  const known = new Map<string, number>(); // 8-byte piece -> how many chosen strings hold it
  for (const c of candidates(docs, opts)) {
    if (chosen.some((x) => x.s.includes(c.s))) continue;
    const g = grams(c.s);
    if (g.length > 0 && g.filter((x) => known.has(x)).length > g.length * MAX_KNOWN_SHARE) continue;
    const inside = chosen.filter((x) => c.s.includes(x.s));
    const freed = inside.reduce((n, x) => n + utf8(x.s), 0);
    const size = utf8(c.s);
    if (used - freed + size > budget) continue;
    if (inside.length) {
      chosen = chosen.filter((x) => !inside.includes(x));
      for (const x of inside) {
        for (const k of grams(x.s)) {
          const n = (known.get(k) ?? 1) - 1;
          if (n > 0) known.set(k, n);
          else known.delete(k);
        }
      }
    }
    chosen.push(c);
    for (const k of g) known.set(k, (known.get(k) ?? 0) + 1);
    used += size - freed;
  }
  chosen.sort((a, b) => a.score - b.score || (a.s < b.s ? -1 : a.s > b.s ? 1 : 0));
  return chosen.map((c) => c.s);
}

export interface BuiltDict {
  bytes: Uint8Array;
  jsonSection: string;
  programSection: string;
}

/** The JSON section first (at most jsonMaxBytes), then programs filling the rest. */
export function buildDictionary(programs: readonly string[], json: readonly string[], opts: DictOptions = DEFAULT_DICT_OPTIONS): BuiltDict {
  const jsonSection = selectSection(json, opts.jsonMaxBytes, opts).join("");
  const programSection = selectSection(programs, opts.maxBytes - utf8(jsonSection), opts).join("");
  const bytes = new TextEncoder().encode(jsonSection + programSection);
  if (bytes.length > opts.maxBytes) throw new Error(`dictionary is ${bytes.length} bytes, over ${opts.maxBytes}`);
  return { bytes, jsonSection, programSection };
}
