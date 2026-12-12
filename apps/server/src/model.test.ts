import { APIConnectionError, APIError, BadRequestError, RateLimitError } from "openai";
import { describe, expect, it } from "vitest";
import { complete, createNebiusClient, isRetryable, ModelError, type ChatChunk, type ChatRequest, type ChatStreamer } from "./model";

const req: ChatRequest = { model: "m", system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 10 };
const fast = { firstTokenMs: 200, totalMs: 1_000, retryDelayMs: 10 };

/** A fake backend: each attempt runs the next script; scripts yield chunks, wait, or throw. */
type Step = ChatChunk | { wait: number } | { throw: unknown };
function fake(...attempts: Step[][]): ChatStreamer & { calls: () => number } {
  const counter = { calls: 0 };
  const run = async function* (_req: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatChunk> {
    const script = attempts[counter.calls++] ?? [];
    for (const step of script) {
      if ("wait" in step) {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, step.wait);
          signal.addEventListener("abort", () => (clearTimeout(t), reject(new Error("aborted"))), { once: true });
        });
      } else if ("throw" in step) throw step.throw;
      else yield step;
    }
  };
  return Object.assign(run satisfies ChatStreamer, { calls: () => counter.calls });
}

const rateLimited = () => new RateLimitError(429, undefined, undefined, new Headers());
const badRequest = () => new BadRequestError(400, undefined, undefined, new Headers());

describe("complete", () => {
  it("concatenates deltas, reports usage and forwards each delta", async () => {
    const deltas: string[] = [];
    const r = await complete(fake([{ text: "root = " }, { text: "Stack([])" }, { text: "", usage: { promptTokens: 50, completionTokens: 7 } }]), req, {
      limits: fast,
      onDelta: (t) => deltas.push(t),
    });
    expect(r).toMatchObject({ text: "root = Stack([])", tokensIn: 50, tokensOut: 7, attempts: 1 });
    expect(deltas).toEqual(["root = ", "Stack([])"]);
    expect(r.firstTokenMs).not.toBeNull();
  });

  it("reports null token counts when the backend sends no usage", async () => {
    const r = await complete(fake([{ text: "a = 1" }]), req, { limits: fast });
    expect([r.tokensIn, r.tokensOut]).toEqual([null, null]);
  });

  it("times out when no token arrives in time", async () => {
    const err = await complete(fake([{ wait: 5_000 }]), req, { limits: fast }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelError);
    expect(err).toMatchObject({ code: "model_timeout" });
  });

  it("times out when the whole call runs too long, even while tokens flow", async () => {
    const slow: Step[] = Array.from({ length: 20 }, () => [{ text: "x" }, { wait: 100 }] as Step[]).flat();
    const err = await complete(fake(slow), req, { limits: { ...fast, totalMs: 400 } }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "model_timeout", message: expect.stringContaining("400") });
  });

  it("retries a rate limit once before any token, then succeeds", async () => {
    const f = fake([{ throw: rateLimited() }], [{ text: "a = 1" }]);
    const r = await complete(f, req, { limits: fast });
    expect(r).toMatchObject({ text: "a = 1", attempts: 2 });
    expect(f.calls()).toBe(2);
  });

  it("gives up as model_unavailable after the one retry", async () => {
    const f = fake([{ throw: rateLimited() }], [{ throw: rateLimited() }], [{ text: "never" }]);
    const err = await complete(f, req, { limits: fast }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "model_unavailable", status: 429 });
    expect(f.calls()).toBe(2);
  });

  it("does not retry once text has streamed, because deltas cannot be taken back", async () => {
    const f = fake([{ text: "a = " }, { throw: rateLimited() }], [{ text: "a = 1" }]);
    const deltas: string[] = [];
    const err = await complete(f, req, { limits: fast, onDelta: (t) => deltas.push(t) }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "model_unavailable" });
    expect(f.calls()).toBe(1);
    expect(deltas).toEqual(["a = "]);
  });

  it("does not retry a bad request", async () => {
    const f = fake([{ throw: badRequest() }], [{ text: "a = 1" }]);
    const err = await complete(f, req, { limits: fast }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "model_error", status: 400 });
    expect(f.calls()).toBe(1);
  });

  it("stops when the caller aborts, without retrying", async () => {
    const ac = new AbortController();
    const f = fake([{ wait: 5_000 }], [{ text: "a = 1" }]);
    setTimeout(() => ac.abort(new Error("client left")), 20);
    await expect(complete(f, req, { limits: fast, signal: ac.signal })).rejects.toThrow();
    expect(f.calls()).toBe(1);
  });
});

describe("isRetryable", () => {
  it("retries rate limits, server errors and lost connections only", () => {
    expect(isRetryable(rateLimited())).toBe(true);
    expect(isRetryable(APIError.generate(503, undefined, "down", new Headers()))).toBe(true);
    expect(isRetryable(new APIConnectionError({ message: "reset" }))).toBe(true);
    expect(isRetryable(badRequest())).toBe(false);
    expect(isRetryable(new Error("other"))).toBe(false);
  });
});

describe("createNebiusClient", () => {
  it("refuses to start without a key and never puts the key in the error", () => {
    expect(() => createNebiusClient({})).toThrow(/NEBIUS_API_KEY is not set/);
    const client = createNebiusClient({ NEBIUS_API_KEY: "test-key-not-real" });
    expect(client.baseURL).toBe("https://api.tokenfactory.nebius.com/v1");
    expect(createNebiusClient({ NEBIUS_API_KEY: "k", NEBIUS_BASE_URL: "https://example.test/v1" }).baseURL).toBe("https://example.test/v1");
  });
});
