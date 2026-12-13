// Turn handling (SPEC §8): one user message or phone action in, one cleaned program or patch
// out, streamed as it is generated. HTTP-free, so tests drive it directly.

import { mergeStatements } from "@openuidev/lang-core";
import { type ChatRequest, type ChatStreamer, complete, type CompletionResult, MAX_TOKENS, ModelError } from "./model";
import { cleanProgram, systemPrompt } from "./prompt";
import { recordTurn, type Session } from "./sessions";

export type TurnInput = { user: { text: string } } | { action: { message: string; context?: unknown; formState?: unknown } };

export interface TurnDone {
  program: string;
  mode: "full" | "patch";
  tokensIn: number | null;
  tokensOut: number | null;
  ms: number;
  /** The live model failed before writing anything and the recorded program was sent instead. */
  replayed?: { reason: string };
}

/** The text of the user turn (SPEC §8 step 3). OpenUI message markers never reach the model. */
export function userTurnText(input: TurnInput): string {
  const text =
    "user" in input
      ? input.user.text
      : `User clicked: "${input.action.message}". Form: ${JSON.stringify(input.action.formState ?? {})}. Context: ${JSON.stringify(input.action.context ?? null)}.`;
  return text.replaceAll("]]>openui:", "");
}

export interface TurnDeps {
  streamer: ChatStreamer;
  model: string;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
  /**
   * Replay recordings to use when the live model fails before its first token (SPEC §19, venue
   * internet). A failure after text has streamed is not replaced: statements are already on air.
   */
  fallback?: ChatStreamer;
}

/**
 * Runs a turn against the session: full mode on an empty program, patch mode otherwise. On
 * success the session holds the merged program and the turn is in its history.
 */
export async function runTurn(session: Session, input: TurnInput, deps: TurnDeps): Promise<TurnDone> {
  const mode = session.program.trim() === "" ? "full" : "patch";
  const user = userTurnText(input);
  const req: ChatRequest = {
    model: deps.model,
    system: systemPrompt(mode === "patch"),
    messages: [...session.history, { role: "user", content: user }],
    maxTokens: MAX_TOKENS[mode],
    mode,
  };
  let streamed = false;
  const onDelta = (text: string) => {
    streamed = true;
    deps.onDelta?.(text);
  };
  const opts = { onDelta, ...(deps.signal ? { signal: deps.signal } : {}) };
  let result: CompletionResult;
  let replayed: TurnDone["replayed"];
  try {
    result = await complete(deps.streamer, req, opts);
  } catch (err) {
    if (!deps.fallback || streamed || !(err instanceof ModelError) || deps.signal?.aborted) throw err;
    replayed = { reason: err.code };
    result = await complete(deps.fallback, req, opts);
  }
  const cleaned = cleanProgram(result.text);
  session.program = mode === "patch" ? mergeStatements(session.program, cleaned) : cleaned;
  recordTurn(session, user, cleaned);
  return {
    program: cleaned,
    mode,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    ms: Math.round(result.ms),
    ...(replayed ? { replayed } : {}),
  };
}

/** Asks for a corrected version of one invalid statement (SPEC §8 "Correction loop"). */
export async function runFix(statement: string, errors: unknown, deps: TurnDeps & { program: string }): Promise<string> {
  const result = await complete(
    deps.streamer,
    {
      model: deps.model,
      system: systemPrompt(true),
      messages: [
        {
          role: "user",
          content:
            `Current program:\n${deps.program || "(empty)"}\n\n` +
            `This statement failed validation:\n${statement}\n\nErrors: ${JSON.stringify(errors)}\n\n` +
            "Reply with only the corrected statement, on one line. Use only components and tools from the library.",
        },
      ],
      maxTokens: MAX_TOKENS.patch,
      mode: "fix",
    },
    deps.signal ? { signal: deps.signal } : {},
  );
  return cleanProgram(result.text);
}
