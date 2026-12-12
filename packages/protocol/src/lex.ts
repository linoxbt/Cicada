// A lexer that mirrors the token boundaries of @openuidev/lang-core's `tokenize`
// (validation-*.mjs in lang-core 1.3.0), but keeps each token's source text. Minify and the
// priority classifier use it, so both see the program exactly as the parser will.
//
// Differences that do not change boundaries: `-` is always its own punct token (lang-core
// folds it into a negative number only after an operator, and re-joining "-" and "1" gives
// the same text), and characters lang-core skips are kept as punct.

export type TokenKind = "word" | "number" | "string" | "punct" | "space" | "newline" | "comment";

export interface Token {
  kind: TokenKind;
  text: string;
}

const isAlpha = (c: string) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";
const isDigit = (c: string) => c >= "0" && c <= "9";
const isWordChar = (c: string) => isAlpha(c) || isDigit(c);
const TWO_CHAR = new Set(["==", "!=", ">=", "<=", "&&", "||"]);

export function lex(src: string): Token[] {
  const out: Token[] = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i]!;
    const start = i;
    if (c === " " || c === "\t" || c === "\r") {
      while (i < n && (src[i] === " " || src[i] === "\t" || src[i] === "\r")) i++;
      out.push({ kind: "space", text: src.slice(start, i) });
    } else if (c === "\n") {
      i++;
      out.push({ kind: "newline", text: "\n" });
    } else if (c === "#" || (c === "/" && src[i + 1] === "/")) {
      while (i < n && src[i] !== "\n") i++;
      out.push({ kind: "comment", text: src.slice(start, i) });
    } else if (c === '"' || c === "'") {
      i++;
      while (i < n) {
        if (src[i] === "\\") i += 2;
        else if (src[i] === c) {
          i++;
          break;
        } else i++;
      }
      out.push({ kind: "string", text: src.slice(start, Math.min(i, n)) });
    } else if (isDigit(c)) {
      while (i < n && isDigit(src[i]!)) i++;
      if (src[i] === "." && i + 1 < n && isDigit(src[i + 1]!)) {
        i++;
        while (i < n && isDigit(src[i]!)) i++;
      }
      if (src[i] === "e" || src[i] === "E") {
        i++;
        if (src[i] === "+" || src[i] === "-") i++;
        while (i < n && isDigit(src[i]!)) i++;
      }
      out.push({ kind: "number", text: src.slice(start, i) });
    } else if ((c === "$" || c === "@") && i + 1 < n && isAlpha(src[i + 1]!)) {
      i++;
      while (i < n && isWordChar(src[i]!)) i++;
      out.push({ kind: "word", text: src.slice(start, i) });
    } else if (isAlpha(c)) {
      while (i < n && isWordChar(src[i]!)) i++;
      out.push({ kind: "word", text: src.slice(start, i) });
    } else {
      const two = src.slice(i, i + 2);
      i += TWO_CHAR.has(two) ? 2 : 1;
      out.push({ kind: "punct", text: src.slice(start, i) });
    }
  }
  return out;
}

/** Tokens that carry meaning: no spaces, newlines or comments. */
export function significant(tokens: Token[]): Token[] {
  return tokens.filter((t) => t.kind !== "space" && t.kind !== "newline" && t.kind !== "comment");
}
