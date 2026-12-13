import { describe, expect, it } from "vitest";
import { MIC_CONSTRAINTS, voiceProcessingLeftOn } from "./webaudio";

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
