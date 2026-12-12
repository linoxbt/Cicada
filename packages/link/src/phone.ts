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

/** An OpenUI toolProvider whose every tool runs on the laptop, over the air (RPC_CALL). */
export function phoneToolProvider(link: Pick<ReceiverLink, "call">, names: readonly string[]): Record<string, ToolFunction> {
  const tools: Record<string, ToolFunction> = {};
  for (const name of names) {
    tools[name] = async (args) => {
      const r = (await link.call(name, args ?? {})) as { ok?: unknown; d?: unknown; e?: unknown };
      if (r?.ok === true) return r.d;
      throw new RemoteToolError(name, typeof r?.e === "string" && r.e ? r.e : `${name} failed`);
    };
  }
  return tools;
}
