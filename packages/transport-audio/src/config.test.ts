import { describe, expect, it } from "vitest";
import { DEFAULT_AUDIO_CONFIG, audioConfigFrom, audioConfigFromQuery } from "./config";
import { PROTOCOLS, protocolId } from "./protocols";

describe("audioConfigFrom", () => {
  it("defaults to the simulated Gate A choice", () => {
    expect(audioConfigFrom({})).toEqual({ protocol: "AUDIBLE_FAST", dss: true, volume: 25, frameMax: 120 });
  });

  it("reads every variable, case-insensitively for names and on/off", () => {
    expect(audioConfigFrom({ CICADA_PROTOCOL: "ultrasound_fast", CICADA_DSS: "OFF", CICADA_VOLUME: "35", CICADA_FRAME_MAX: "60" })).toEqual({
      protocol: "ULTRASOUND_FAST",
      dss: false,
      volume: 35,
      frameMax: 60,
    });
  });

  it("treats blank values as missing", () => {
    expect(audioConfigFrom({ CICADA_PROTOCOL: "  ", CICADA_VOLUME: "" })).toEqual(DEFAULT_AUDIO_CONFIG);
  });

  it("rejects values that would make the two devices disagree", () => {
    expect(() => audioConfigFrom({ CICADA_PROTOCOL: "FAST" })).toThrow(/CICADA_PROTOCOL/);
    expect(() => audioConfigFrom({ CICADA_DSS: "yes" })).toThrow(/CICADA_DSS/);
    expect(() => audioConfigFrom({ CICADA_VOLUME: "0" })).toThrow(/CICADA_VOLUME/);
    expect(() => audioConfigFrom({ CICADA_FRAME_MAX: "141" })).toThrow(/CICADA_FRAME_MAX/);
  });

  it("takes URL overrides over a base", () => {
    expect(audioConfigFromQuery("?dss=off&frameMax=60", DEFAULT_AUDIO_CONFIG)).toEqual({ ...DEFAULT_AUDIO_CONFIG, dss: false, frameMax: 60 });
  });
});

describe("protocolId", () => {
  it("is the index HELLO has always carried", () => {
    expect(PROTOCOLS.map(protocolId)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(protocolId("AUDIBLE_FAST")).toBe(1);
  });
});
