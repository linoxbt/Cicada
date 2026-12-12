// Builds the fake-microphone recording for the browser test: a small sweep encoded by the same
// ggwave build the page uses, written as a 48 kHz WAV. Chromium loops the file as its mic input.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BAND_PROTOCOLS, framesOf, planSweep, type PlannedSetting } from "../core";
import { createModem, loadGgwave } from "@cicada/transport-audio/modem";
import { encodeWav16, sequence } from "../wav";

export const FIXTURE_WAV = fileURLToPath(new URL("./.artifacts/fake-mic.wav", import.meta.url));
export const FIXTURE_RUN_ID = 77;
const RATE = 48_000;

/** The settings in the recording: plain FAST at 20 and 60 B, and FASTEST 20 B with DSS. */
export function fixturePlan(): PlannedSetting[] {
  const base = { runId: FIXTURE_RUN_ID, volume: 25, framesPerSetting: 3, gapMs: 150, includeBinary: false };
  const plain = planSweep({ ...base, protocols: ["AUDIBLE_FAST"], dss: false, frameSizes: [20, 60] });
  const dss = planSweep({ ...base, protocols: ["AUDIBLE_FASTEST"], dss: true, frameSizes: [20] });
  // planSweep numbers settings from 0; keep ids unique across the two calls.
  return [...plain, ...dss.map((s, i) => ({ ...s, settingId: plain.length + i }))];
}

export async function writeFixture(path = FIXTURE_WAV): Promise<{ path: string; frames: number; seconds: number }> {
  const gg = await loadGgwave();
  const plain = createModem(gg, { sampleRate: RATE, dss: false, rxProtocols: BAND_PROTOCOLS.audible });
  const dss = createModem(gg, { sampleRate: RATE, dss: true, rxProtocols: BAND_PROTOCOLS.audible });
  try {
    const clips = fixturePlan().flatMap((s) => framesOf(FIXTURE_RUN_ID, s).map((f) => (s.dss ? dss : plain).encode(f, s.protocol, s.volume)));
    const audio = sequence(clips, RATE, 150, 1000);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, encodeWav16(audio, RATE));
    return { path, frames: clips.length, seconds: audio.length / RATE };
  } finally {
    plain.dispose();
    dss.dispose();
  }
}
