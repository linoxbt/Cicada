// The phone's saved state (SPEC §12 "Persistence"): the committed base program, the form's
// state and the session byte, as an OpenUI stored message in localStorage. A reload, in airplane
// mode too, keeps the screen, the half-filled form and the session, so frames keep arriving
// without a new HELLO.

import { buildMessage, parseMessage } from "@openuidev/lang-core";

export const STORAGE_KEY = "cicada.phone.v1";

export interface Saved {
  /** The committed base program. */
  program: string;
  /** The session byte (1–255). */
  session: number;
  /** The library hash of the build that saved it; another build discards it. */
  library: string;
  /** The Renderer's state, passed back as `initialState`. */
  formState: Record<string, unknown>;
}

type KeyValue = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Saves; storage errors (quota, private mode) are ignored: the phone works without it. */
export function save(storage: KeyValue | null, s: Saved): void {
  try {
    storage?.setItem(
      STORAGE_KEY,
      buildMessage({ content: s.program, context: { formState: s.formState }, attributes: { library: s.library, session: String(s.session) }, end: true }),
    );
  } catch {
    // nothing to do
  }
}

/** The saved state, or null when there is none or it is unreadable. */
export function load(storage: KeyValue | null): Saved | null {
  let raw: string | null = null;
  try {
    raw = storage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
  if (!raw) return null;
  const m = parseMessage(raw);
  const session = Number(m.attributes.session);
  if (!m.end || !Number.isInteger(session) || session < 1 || session > 255 || !m.attributes.library) return null;
  const ctx = m.context as { formState?: unknown } | null;
  const formState = ctx && typeof ctx.formState === "object" && ctx.formState !== null && !Array.isArray(ctx.formState) ? (ctx.formState as Record<string, unknown>) : {};
  return { program: m.content.trim(), session, library: m.attributes.library, formState };
}

export function clear(storage: KeyValue | null): void {
  try {
    storage?.removeItem(STORAGE_KEY);
  } catch {
    // nothing to do
  }
}

/** localStorage when the page may use it, else null. */
export function browserStorage(): KeyValue | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}
