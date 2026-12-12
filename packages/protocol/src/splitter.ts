// Streaming statement splitter (SPEC §10 step 1). Feed it the model's text as it streams;
// it emits each OpenUI Lang statement as soon as the statement is known to be complete.
//
// It follows lang-core's own `split` so the sender and the parser agree on boundaries:
// - Strings are double- or single-quoted, with backslash escapes, and may span lines.
// - A newline ends a statement only at bracket depth 0 and outside an open ternary.
// - A line that starts with `?` (or `:` inside a ternary) continues the statement above,
//   so a finished statement is held until the next line's first character arrives.
// - `#` and `//` comments are dropped; so are code fence lines (```), blank lines and any
//   line that does not start like a statement (`name =` or `$name =`), such as prose.

export interface Statement {
  /** The text before the first `=`: the statement's identifier. */
  name: string;
  /** The statement as the model wrote it, trimmed. Minify before sending. */
  text: string;
  /** True for `$variable` declarations. */
  isState: boolean;
}

const STATEMENT_START = /^\s*(\$?[A-Za-z_]\w*)\s*=[^=]/;
/** A prefix that could still grow into a statement start or a fence. */
const MAYBE_START = /^\s*(\$|\$?[A-Za-z_]\w*\s*|\$?[A-Za-z_]\w*\s*=|`{1,2})?$/;

type Mode = "line" | "statement" | "skip";

export class StatementSplitter {
  private mode: Mode = "line";
  private buf = "";
  private quote: '"' | "'" | null = null;
  private escaped = false;
  private depth = 0;
  private ternary = 0;
  private comment = false;
  private slash = false;
  /** A statement ended at a newline; waiting to see whether the next line continues it. */
  private held = false;
  private out: Statement[] = [];

  /** Adds streamed text. Returns the statements it completed, in order. */
  push(chunk: string): Statement[] {
    for (const c of chunk) this.char(c);
    return this.take();
  }

  /** Ends the stream and returns the final statements, including an unfinished last line. */
  end(): Statement[] {
    if (this.mode === "statement") this.emit();
    this.resetLine();
    return this.take();
  }

  private take(): Statement[] {
    const out = this.out;
    this.out = [];
    return out;
  }

  private char(c: string): void {
    if (this.mode === "skip") {
      if (c === "\n") this.resetLine();
      return;
    }
    if (this.mode === "line") return this.lineChar(c);
    if (this.held) {
      if (c === " " || c === "\t" || c === "\r" || c === "\n") return;
      this.held = false;
      if (c === "?" || (c === ":" && this.ternary > 0)) {
        this.buf += "\n";
        return this.statementChar(c);
      }
      this.emit();
      this.resetLine();
      return this.lineChar(c);
    }
    this.statementChar(c);
  }

  /** At the start of a line: decide whether it is a statement, a fence or something to skip. */
  private lineChar(c: string): void {
    if (c === "\n") {
      this.resetLine(); // blank, or a line that never became a statement (`name =` alone)
      return;
    }
    this.buf += c;
    if (this.buf.trimStart().startsWith("```")) {
      this.mode = "skip";
      return;
    }
    if (STATEMENT_START.test(this.buf)) {
      const line = this.buf;
      this.buf = "";
      this.mode = "statement";
      for (const ch of line) this.statementChar(ch);
      return;
    }
    if (!MAYBE_START.test(this.buf)) this.mode = "skip";
  }

  private statementChar(c: string): void {
    if (this.comment) {
      if (c !== "\n") return;
      this.comment = false;
    }
    if (this.quote) {
      this.buf += c;
      if (this.escaped) this.escaped = false;
      else if (c === "\\") this.escaped = true;
      else if (c === this.quote) this.quote = null;
      return;
    }
    if (this.slash) {
      this.slash = false;
      if (c === "/") {
        this.buf = this.buf.slice(0, -1);
        this.comment = true;
        return;
      }
    }
    switch (c) {
      case "#":
        this.comment = true;
        return;
      case "/":
        this.slash = true;
        break;
      case '"':
      case "'":
        this.quote = c;
        break;
      case "(":
      case "[":
      case "{":
        this.depth++;
        break;
      case ")":
      case "]":
      case "}":
        if (this.depth > 0) this.depth--;
        break;
      case "?":
        if (this.depth === 0) this.ternary++;
        break;
      case ":":
        if (this.depth === 0 && this.ternary > 0) this.ternary--;
        break;
      case "\n":
        if (this.depth === 0 && this.ternary === 0) {
          this.held = true;
          return;
        }
        break;
    }
    this.buf += c;
  }

  private emit(): void {
    const text = this.buf.trim();
    const m = STATEMENT_START.exec(text + " ");
    // `name =` with nothing after it is not a statement; lang-core drops it too.
    if (m && text.slice(text.indexOf("=") + 1).trim() !== "") {
      this.out.push({ name: m[1]!, text, isState: m[1]!.startsWith("$") });
    }
  }

  private resetLine(): void {
    this.mode = "line";
    this.buf = "";
    this.quote = null;
    this.escaped = false;
    this.depth = 0;
    this.ternary = 0;
    this.comment = false;
    this.slash = false;
    this.held = false;
  }
}

/** Splits a complete text in one call. */
export function splitStatements(text: string): Statement[] {
  const s = new StatementSplitter();
  return [...s.push(text), ...s.end()];
}
