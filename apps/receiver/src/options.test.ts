import { DEFAULT_AUDIO_CONFIG } from "@cicada/transport-audio/config";
import { describe, expect, it } from "vitest";
import { optionsFromUrl } from "./phone";

describe("the phone's link from its URL (A18)", () => {
  it("defaults to sound and accepts each link by name", () => {
    expect(optionsFromUrl("", DEFAULT_AUDIO_CONFIG).transport).toBe("audio");
    for (const t of ["audio", "broadcast", "wifi", "bluetooth"]) expect(optionsFromUrl(`?transport=${t}`, DEFAULT_AUDIO_CONFIG).transport).toBe(t);
    expect(optionsFromUrl("?transport=carrier-pigeon", DEFAULT_AUDIO_CONFIG).transport).toBe("audio");
  });

  it("takes a hub address only when given", () => {
    expect(optionsFromUrl("?transport=wifi", DEFAULT_AUDIO_CONFIG).hub).toBeUndefined();
    expect(optionsFromUrl("?transport=wifi&hub=wss://192.168.43.1:5173/api/link?role=phone", DEFAULT_AUDIO_CONFIG).hub).toBe("wss://192.168.43.1:5173/api/link?role=phone");
  });
});
