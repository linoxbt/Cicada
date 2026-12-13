import { describe, expect, it } from "vitest";
import { boot } from "./boot";

async function health(env: NodeJS.ProcessEnv, opts: Parameters<typeof boot>[1] = {}) {
  const { app } = boot(env, opts);
  const res = await app.request("/api/health");
  return (await res.json()) as { ok: boolean; model: string; replay: boolean };
}

describe("boot", () => {
  it("with no model and no replay, turns are unavailable (local default)", async () => {
    expect(await health({})).toMatchObject({ ok: false, replay: false });
  });

  it("the hosted build answers from the recordings when no model is configured", async () => {
    expect(await health({}, { replayWhenNoModel: true })).toMatchObject({ ok: true, model: "replay", replay: true });
  });

  it("a configured model wins over replayWhenNoModel", async () => {
    const h = await health({ NEBIUS_API_KEY: "test-key-not-real", NEBIUS_MODEL: "some/model" }, { replayWhenNoModel: true });
    expect(h).toMatchObject({ ok: true, model: "some/model", replay: false });
  });

  it("DEMO_REPLAY=1 always replays", async () => {
    expect(await health({ DEMO_REPLAY: "1", NEBIUS_API_KEY: "k", NEBIUS_MODEL: "m" })).toMatchObject({ model: "replay", replay: true });
  });
});
