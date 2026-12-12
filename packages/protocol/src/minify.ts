// Minification (SPEC §10 step 3): drop whitespace and comments outside strings, keeping one
// space only where two tokens would otherwise merge into a different token. Strings keep
// their exact source text. The test requirement is that parse(minify(s)) equals parse(s).

import { type Token, lex, significant } from "./lex";

function needsSpace(prev: Token, next: Token): boolean {
  const wordy = (t: Token) => t.kind === "word" || t.kind === "number";
  // `a b`, `1 e5`, `x 2`: identifiers, keywords and numbers would run together.
  if (wordy(prev) && wordy(next)) return true;
  // `1 .5` would lex as the number 1.5.
  if (prev.kind === "number" && next.text.startsWith(".")) return true;
  if (prev.kind === "punct" && next.kind === "punct") {
    const pair = prev.text.slice(-1) + next.text[0];
    // `= =` -> `==`, `! =`, `< =`, `> =`, `& &`, `| |`, and `/ /` would start a comment.
    if (["==", "!=", "<=", ">=", "&&", "||", "//"].includes(pair)) return true;
  }
  return false;
}

export function minify(src: string): string {
  const tokens = significant(lex(src));
  let out = "";
  let prev: Token | null = null;
  for (const t of tokens) {
    if (prev && needsSpace(prev, t)) out += " ";
    out += t.text;
    prev = t;
  }
  return out;
}
