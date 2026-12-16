import { describe, expect, it, vi } from "vitest";
import { MIC_CONSTRAINTS, PLAY_GUARD_MS, WebAudioIO, voiceProcessingLeftOn } from "./webaudio";

describe("voice processing check (SPEC §11, §19)", () => {
  it("asks for all three flags off", () => {
    expect(MIC_CONSTRAINTS.audio).toMatchObject({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });
  });

  it("names the flags a browser left on and ignores those it doesn't report", () => {
    expect(voiceProcessingLeftOn({ echoCancellation: false, noiseSuppression: false, autoGainControl: false })).toEqual([]);
    expect(voiceProcessingLeftOn({ echoCancellation: true, autoGainControl: true })).toEqual(["echoCancellation", "autoGainControl"]);
    expect(voiceProcessingLeftOn({})).toEqual([]);
  });
});

describe("WebAudioIO.play (audit A6)", () => {
  /** An AudioContext stand-in whose sources never end, optionally suspended. */
  function fakeContext(state: "running" | "suspended") {
    const ctx = {
      state,
      sampleRate: 48_000,
      resumed: 0,
      stopped: 0,
      destination: {},
      resume: async () => {
        ctx.resumed++;
        ctx.state = "running";
      },
      createBuffer: () => ({ copyToChannel: () => {} }),
      createBufferSource: () => ({
        buffer: null as unknown,
        onended: null as (() => void) | null,
        connect: () => {},
        disconnect: () => {},
        start: () => {},
        stop: () => {
          ctx.stopped++;
        },
      }),
    };
    return ctx;
  }

  it("resumes a suspended context and does not wait forever for a sound that never ends", async () => {
    vi.useFakeTimers();
    try {
      const ctx = fakeContext("suspended");
      const io = new WebAudioIO(ctx as unknown as AudioContext);
      let done = false;
      const p = io.play(new Float32Array(4800)).then(() => (done = true)); // 0.1 s
      await vi.advanceTimersByTimeAsync(0);
      expect(ctx.resumed).toBe(1);
      await vi.advanceTimersByTimeAsync(PLAY_GUARD_MS);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(150);
      await p;
      expect(done).toBe(true);
      expect(ctx.stopped).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
