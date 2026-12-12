// The harness must not invent losses or successes: with the channel bypassed it decodes every
// frame, and the physics it models must push results the right way.

import { beforeAll, describe, expect, it } from "vitest";
import type { GgwaveModule } from "ggwave";
import { planSweep, type SpikeProtocol } from "../audio-spike/core";
import { loadGgwave } from "@cicada/transport-audio/modem";
import { TYPICAL_DEVICES, WEAK_DEVICES, type Scenario } from "./channel";
import { buildStream, simulateSetting } from "./sim";

let gg: GgwaveModule;
beforeAll(async () => {
  gg = await loadGgwave();
});

const scenario: Scenario = { id: "t", distance: "0.5m", room: "quiet", distanceM: 0.5, noise: "quiet", devices: TYPICAL_DEVICES, captureRate: 48_000 };
const setting = (protocol: SpikeProtocol, frameBytes = 20, frames = 4) =>
  planSweep({ runId: 9, protocols: [protocol], dss: false, frameSizes: [frameBytes], volume: 25, framesPerSetting: frames, gapMs: 150, includeBinary: false })[0]!;

describe("simulation harness", () => {
  it("lays frames out with the page's gap and measures the sounding level only", () => {
    const a = new Float32Array(4800).fill(0.5);
    const { stream, signalRms } = buildStream([a, a], 150, 0.1);
    expect(stream.length).toBe(4800 + 2 * (4800 + 7200) + 48_000);
    expect(stream[4800]).toBe(0.5);
    expect(stream[4800 + 4800]).toBe(0); // the gap
    expect(stream[4800 + 4800 + 7200]).toBe(0.5);
    expect(signalRms).toBeCloseTo(0.5, 6);
  });

  it("decodes every frame when the channel is bypassed", () => {
    for (const p of ["AUDIBLE_FAST", "ULTRASOUND_FASTEST"] as const) {
      const r = simulateSetting(gg, { scenario, runId: 9, setting: setting(p), seed: 1, ideal: true });
      expect(r).toMatchObject({ expected: 4, crcPass: 4, exact: 4, corrupted: 0 });
    }
  });

  it("decodes audible frames at 0.5 m in a quiet room with typical devices", () => {
    const r = simulateSetting(gg, { scenario, runId: 9, setting: setting("AUDIBLE_FAST"), seed: 2 });
    expect(r.exact).toBe(4);
    expect(r.snrDb).toBeGreaterThan(15);
  });

  it("loses ultrasound on a speaker that can't play it", () => {
    const weak = { ...scenario, distance: "1m", distanceM: 1, devices: WEAK_DEVICES };
    const r = simulateSetting(gg, { scenario: weak, runId: 9, setting: setting("ULTRASOUND_FAST"), seed: 3 });
    expect(r.exact).toBe(0);
    expect(r.snrDb).toBeLessThan(0);
  });

  it("repeats exactly for the same seed", () => {
    const job = { scenario: { ...scenario, distance: "2m", distanceM: 2 }, runId: 9, setting: setting("AUDIBLE_NORMAL"), seed: 4 };
    expect(simulateSetting(gg, job)).toEqual(simulateSetting(gg, job));
  });
});
