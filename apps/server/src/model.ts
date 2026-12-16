// The model call (SPEC §5 "Model", §8 "Errors and limits"): streaming chat completions against
// Nebius Token Factory through its OpenAI-compatible API, with the spec's timeouts and one
// retry. The key is read from the environment on the server only and never logged.

import OpenAI, { APIConnectionError, APIError } from "openai";

export const DEFAULT_BASE_URL = "https://api.tokenfactory.nebius.com/v1";
export const TEMPERATURE = 0.2;
export const MAX_TOKENS = { full: 900, patch: 300 } as const;
export interface Limits {
  firstTokenMs: number;
  totalMs: number;
  retryDelayMs: number;
}
export const LIMITS: Readonly<Limits> = { firstTokenMs: 30_000, totalMs: 90_000, retryDelayMs: 2_000 };

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  model: string;
  system: string;
  messages: ChatMessage[];
  maxTokens: number;
  temperature?: number;
  /** Which kind of turn this is, for logs and replay mode. Not sent to the model. */
  mode?: "full" | "patch" | "fix";
}

export interface ChatChunk {
  text: string;
  usage?: { promptTokens: number; completionTokens: number };
  /** Why the model stopped ("stop", "length", ...), on the last chunk when the backend says. */
  finish?: string;
}

/** A streaming chat backend. The real one wraps the OpenAI SDK; tests pass a fake. */
export type ChatStreamer = (req: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatChunk>;

export type ModelErrorCode = "model_timeout" | "model_unavailable" | "model_error";

export class ModelError extends Error {
  constructor(
    readonly code: ModelErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ModelError";
  }
}

export interface CompletionResult {
  text: string;
  tokensIn: number | null;
  tokensOut: number | null;
  ms: number;
  firstTokenMs: number | null;
  attempts: number;
  /** The backend's finish reason; "length" means max_tokens cut the answer off. */
  finish: string | null;
}

export function createNebiusClient(env: NodeJS.ProcessEnv = process.env): OpenAI {
  const apiKey = env.NEBIUS_API_KEY;
  if (!apiKey) throw new ModelError("model_error", "NEBIUS_API_KEY is not set (see .env.example)");
  // The SDK's own retries are off: retry policy is ours (one retry, before any token arrives).
  return new OpenAI({ apiKey, baseURL: env.NEBIUS_BASE_URL || DEFAULT_BASE_URL, maxRetries: 0 });
}

export function nebiusStreamer(client: OpenAI): ChatStreamer {
  return async function* (req, signal) {
    const stream = await client.chat.completions.create(
      {
        model: req.model,
        messages: [{ role: "system", content: req.system }, ...req.messages],
        temperature: req.temperature ?? TEMPERATURE,
        max_tokens: req.maxTokens,
        stream: true,
        stream_options: { include_usage: true },
      },
      { signal },
    );
    for await (const chunk of stream) {
      const text = chunk.choices[0]?.delta?.content ?? "";
      const u = chunk.usage;
      const finish = chunk.choices[0]?.finish_reason ?? undefined;
      yield {
        text,
        ...(u ? { usage: { promptTokens: u.prompt_tokens, completionTokens: u.completion_tokens } } : {}),
        ...(finish ? { finish } : {}),
      };
    }
  };
}

/** Rate limits, server errors and lost connections are worth one retry; bad requests are not. */
export function isRetryable(err: unknown): boolean {
  if (err instanceof APIConnectionError) return true;
  if (err instanceof APIError) return err.status === 429 || (err.status !== undefined && err.status >= 500);
  return false;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

export interface CompletionOptions {
  onDelta?: (text: string) => void;
  limits?: Partial<Limits>;
  /** Cancels the call, for example when the client disconnects. */
  signal?: AbortSignal;
}

/**
 * Streams one completion. Times out with `model_timeout` if no token arrives within 30 s or the
 * whole call passes 90 s. A retryable failure before the first token is retried once after
 * 2 s; after that, or once text has streamed (deltas can't be taken back), it fails with
 * `model_unavailable`.
 */
export async function complete(streamer: ChatStreamer, req: ChatRequest, opts: CompletionOptions = {}): Promise<CompletionResult> {
  const limits = { ...LIMITS, ...opts.limits };
  const t0 = performance.now();
  for (let attempt = 1; ; attempt++) {
    const ac = new AbortController();
    const onOuterAbort = () => ac.abort(opts.signal?.reason);
    opts.signal?.addEventListener("abort", onOuterAbort, { once: true });
    let timedOut: "first" | "total" | null = null;
    const firstTimer = setTimeout(() => ((timedOut = "first"), ac.abort()), limits.firstTokenMs);
    const totalTimer = setTimeout(() => ((timedOut = "total"), ac.abort()), Math.max(0, limits.totalMs - (performance.now() - t0)));
    let text = "";
    let firstTokenMs: number | null = null;
    let usage: ChatChunk["usage"];
    let finish: string | null = null;
    try {
      for await (const chunk of streamer(req, ac.signal)) {
        if (chunk.usage) usage = chunk.usage;
        if (chunk.finish) finish = chunk.finish;
        if (chunk.text) {
          if (firstTokenMs === null) {
            firstTokenMs = performance.now() - t0;
            clearTimeout(firstTimer);
          }
          text += chunk.text;
          opts.onDelta?.(chunk.text);
        }
      }
      return {
        text,
        tokensIn: usage?.promptTokens ?? null,
        tokensOut: usage?.completionTokens ?? null,
        ms: performance.now() - t0,
        firstTokenMs,
        attempts: attempt,
        finish,
      };
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      if (timedOut) {
        throw new ModelError("model_timeout", timedOut === "first" ? `no token within ${limits.firstTokenMs} ms` : `call exceeded ${limits.totalMs} ms`);
      }
      const status = err instanceof APIError ? err.status : undefined;
      if (isRetryable(err) && attempt === 1 && text === "") {
        await sleep(limits.retryDelayMs, opts.signal);
        continue;
      }
      throw new ModelError(isRetryable(err) ? "model_unavailable" : "model_error", err instanceof Error ? err.message : String(err), status);
    } finally {
      clearTimeout(firstTimer);
      clearTimeout(totalTimer);
      opts.signal?.removeEventListener("abort", onOuterAbort);
    }
  }
}
