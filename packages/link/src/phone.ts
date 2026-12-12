// The phone side of the return path (SPEC §11, §16), shared by the receiver app and the
// console's built-in loopback phone so both put exactly the same bytes on the air.

import type { ReceiverLink } from "./receiver";

/** The parts of an OpenUI ActionEvent the return path uses. */
export interface PhoneActionEvent {
  type: string;
  params?: Record<string, unknown>;
  humanFriendlyMessage: string;
  formState?: Record<string, unknown>;
}

/** OpenUI's built-in "send this to the assistant" action, written as `@ToAssistant(...)`. */
export const CONTINUE_CONVERSATION = "continue_conversation";

/** OpenUI's other built-in action: a link. The phone is offline, so it stays on the phone. */
export const OPEN_URL = "open_url";

/**
 * Whether a tap goes back over the air (SPEC §13): `@ToAssistant(...)` and custom actions do;
 * opening a link does not.
 */
export function travels(event: Pick<PhoneActionEvent, "type">): boolean {
  return event.type !== OPEN_URL;
}

function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v).length === 0;
  return false;
}

function same(a: unknown, b: unknown): boolean {
  return a === b || (typeof a === "object" && a !== null && JSON.stringify(a) === JSON.stringify(b));
}

/**
 * The ACTION payload `{ t, m, c, f }` (SPEC §16): event type (`"c"` for continue_conversation),
 * message, context, form state. Empty fields are omitted, and a form field whose value equals
 * its declared default (`defaults`, the parser's `stateDeclarations`) is dropped: the laptop
 * already holds the program and therefore every default.
 */
export function actionPayload(event: PhoneActionEvent, defaults: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const payload: Record<string, unknown> = { t: event.type === CONTINUE_CONVERSATION ? "c" : event.type };
  if (event.humanFriendlyMessage) payload.m = event.humanFriendlyMessage;
  const context = event.params?.context;
  if (!isEmpty(context)) payload.c = context;
  const form: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(event.formState ?? {})) {
    if (k in defaults ? same(v, defaults[k]) : isEmpty(v)) continue;
    form[k] = v;
  }
  if (Object.keys(form).length) payload.f = form;
  return payload;
}

/** The form state the laptop should see: what the payload carried, over the declared defaults. */
export function formStateOf(payload: { f?: unknown }, defaults: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const f = payload.f && typeof payload.f === "object" ? (payload.f as Record<string, unknown>) : {};
  return { ...defaults, ...f };
}

/** Thrown into OpenUI when a tool call over the air fails, so its Mutation/Query shows the error. */
export class RemoteToolError extends Error {
  constructor(
    readonly tool: string,
    message: string,
  ) {
    super(message);
    this.name = "RemoteToolError";
  }
}

export type ToolFunction = (args: Record<string, unknown>) => Promise<unknown>;

/** A re-run that a newer call of the same tool replaced before it was sent (SPEC §13 debounce). */
export class SupersededCallError extends Error {
  constructor(readonly tool: string) {
    super(`${tool}: replaced by a newer call`);
    this.name = "SupersededCallError";
  }
}

/** The timers the debounce needs; the link's clock in production, a virtual one in tests. */
export interface DebounceClock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: never): void;
}

const globalTimers: DebounceClock = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface ToolProviderOptions {
  /**
   * Tools that only read (the contracts' readOnlyHint). Their results are cached by name and
   * arguments, so asking again costs no air; their re-runs are debounced. Every other tool is a
   * mutation: never cached or delayed, and a success clears the cache, since it may have
   * changed what the read tools return.
   */
  readOnly?: ReadonlySet<string>;
  /** Wait before a read tool's re-run goes out; a newer call within it replaces the older. */
  debounceMs?: number;
  clock?: DebounceClock;
}

/** The phone waits this long before re-running a read tool (SPEC §13). */
export const RERUN_DEBOUNCE_MS = 2000;

/** JSON with object keys sorted at every level, so equal arguments make equal cache keys. */
export function stableKey(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v,
  );
}

interface Waiting {
  key: string;
  args: Record<string, unknown>;
  timer: unknown;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}

/**
 * An OpenUI toolProvider whose every tool runs on the laptop, over the air (RPC_CALL), with the
 * two savings of SPEC §13:
 *
 * - A read tool asked again with the same arguments answers from the phone's cache (0 bytes).
 *   OpenUI caches too, but drops an entry once its Query moves on, so switching a select back
 *   would otherwise cost a round trip.
 * - A read tool's first call goes out at once; a re-run (the tool was called before, with other
 *   arguments) waits `debounceMs`. A newer call of the same tool in that wait replaces the older
 *   one, which fails with SupersededCallError: OpenUI ignores the failure of a call its Query no
 *   longer wants, and a failure, unlike a result, is never stored under the wrong arguments.
 */
export function phoneToolProvider(link: Pick<ReceiverLink, "call">, names: readonly string[], opts: ToolProviderOptions = {}): Record<string, ToolFunction> {
  const readOnly = opts.readOnly ?? new Set<string>();
  const debounceMs = opts.debounceMs ?? RERUN_DEBOUNCE_MS;
  const clock = opts.clock ?? globalTimers;
  const cache = new Map<string, unknown>();
  const inFlight = new Map<string, Promise<unknown>>();
  const called = new Set<string>();
  const waiting = new Map<string, Waiting>();

  const send = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    const r = (await link.call(name, args)) as { ok?: unknown; d?: unknown; e?: unknown };
    if (r?.ok === true) return r.d;
    throw new RemoteToolError(name, typeof r?.e === "string" && r.e ? r.e : `${name} failed`);
  };

  const fetchRead = (name: string, key: string, args: Record<string, unknown>): Promise<unknown> => {
    const p = send(name, args).then((d) => {
      cache.set(key, d);
      return d;
    });
    inFlight.set(key, p);
    const forget = () => {
      if (inFlight.get(key) === p) inFlight.delete(key);
    };
    p.then(forget, forget);
    return p;
  };

  const tools: Record<string, ToolFunction> = {};
  for (const name of names) {
    if (!readOnly.has(name)) {
      tools[name] = async (args) => {
        const d = await send(name, args ?? {});
        cache.clear();
        return d;
      };
      continue;
    }
    tools[name] = (raw) => {
      const args = raw ?? {};
      const key = `${name}::${stableKey(args)}`;
      if (cache.has(key)) return Promise.resolve(cache.get(key));
      const flying = inFlight.get(key);
      if (flying) return flying;
      const prev = waiting.get(name);
      if (prev) {
        clock.clearTimeout(prev.timer as never);
        waiting.delete(name);
        if (prev.key !== key) prev.reject(new SupersededCallError(name));
        else {
          // The same arguments again: the newer caller takes over the older one's wait.
          return new Promise((resolve, reject) => {
            const w: Waiting = { ...prev, resolve: (v) => (prev.resolve(v), resolve(v)), reject: (e) => (prev.reject(e), reject(e)), timer: null };
            w.timer = clock.setTimeout(() => go(w), debounceMs);
            waiting.set(name, w);
          });
        }
      }
      if (!called.has(name)) {
        called.add(name);
        return fetchRead(name, key, args);
      }
      return new Promise((resolve, reject) => {
        const w: Waiting = { key, args, timer: null, resolve, reject };
        w.timer = clock.setTimeout(() => go(w), debounceMs);
        waiting.set(name, w);
      });
    };
  }

  function go(w: Waiting): void {
    const name = w.key.slice(0, w.key.indexOf("::"));
    if (waiting.get(name) === w) waiting.delete(name);
    const done = cache.has(w.key) ? Promise.resolve(cache.get(w.key)) : (inFlight.get(w.key) ?? fetchRead(name, w.key, w.args));
    done.then(w.resolve, w.reject);
  }

  return tools;
}
