// One simulated sweep setting, end to end: the frames the spike page would send, played
// back to back with the page's gap, through the simulated channel, into one decoder that
// listens the way the production receiver will (A11/A12: one band, one fixed DSS mode),
// fed in the capture worklet's chunk size.

import type { GgwaveModule } from "ggwave";
import { BAND_PROTOCOLS, bandOf, framesOf, parseFrame, type PlannedSetting } from "../audio-spike/core";
import { createModem, decodeWaveform } from "@cicada/transport-audio/modem";
import { SOURCE_RATE, transmit, type Scenario } from "./channel";
import { rms, rng } from "./dsp";

export interface SettingResult {
  scenarioId: string;
  settingId: number;
  expected: number;
  /** Distinct frame indices that passed the CRC. */
  crcPass: number;
  /** Distinct frame indices whose bytes were exactly right. */
  exact: number;
  /** Decodes that passed the CRC with wrong bytes. */
  corrupted: number;
  airtimeMs: number;
  snrDb: number;
}

export interface SimJob {
  scenario: Scenario;
  runId: number;
  setting: PlannedSetting;
  seed: number;
  /** Bypass the channel entirely (a check that the harness itself loses nothing). */
  ideal?: boolean;
}

/** Builds the transmitted stream: a random lead-in, then each frame followed by the gap. */
export function buildStream(frames: readonly Float32Array[], gapMs: number, leadInS: number): { stream: Float32Array<ArrayBuffer>; signalRms: number } {
  const gap = Math.round((gapMs / 1000) * SOURCE_RATE);
  const lead = Math.round(leadInS * SOURCE_RATE);
  const tail = SOURCE_RATE;
  const total = lead + frames.reduce((n, f) => n + f.length + gap, 0) + tail;
  const stream = new Float32Array(total);
  let at = lead;
  let energy = 0;
  let sounding = 0;
  for (const f of frames) {
    stream.set(f, at);
    at += f.length + gap;
    energy += rms(f) ** 2 * f.length;
    sounding += f.length;
  }
  return { stream, signalRms: Math.sqrt(energy / Math.max(1, sounding)) };
}

export function simulateSetting(gg: GgwaveModule, job: SimJob): SettingResult {
  const { scenario, setting, runId, seed } = job;
  const band = BAND_PROTOCOLS[bandOf(setting.protocol)];
  const tx = createModem(gg, { sampleRate: SOURCE_RATE, dss: setting.dss, rxProtocols: band });
  const rx = createModem(gg, { sampleRate: job.ideal ? SOURCE_RATE : scenario.captureRate, dss: setting.dss, rxProtocols: band });
  try {
    const expectedFrames = framesOf(runId, setting);
    const waves = expectedFrames.map((f) => tx.encode(f, setting.protocol, setting.volume));
    const r = rng(seed);
    const { stream, signalRms } = buildStream(waves, setting.gapMs, 0.2 + 0.6 * r());
    const { captured, snrDb } = job.ideal
      ? { captured: stream, snrDb: Number.POSITIVE_INFINITY }
      : transmit(stream, signalRms, scenario, (seed * 2654435761) >>> 0);

    const crc = new Set<number>();
    const exact = new Set<number>();
    let corrupted = 0;
    for (const bytes of decodeWaveform(rx, captured)) {
      const p = parseFrame(bytes);
      if (!p.ok || p.header.runId !== runId || p.header.settingId !== setting.settingId) continue;
      crc.add(p.header.index);
      const want = expectedFrames[p.header.index];
      if (want && want.length === bytes.length && want.every((b, i) => b === bytes[i])) exact.add(p.header.index);
      else corrupted++;
    }
    return {
      scenarioId: scenario.id,
      settingId: setting.settingId,
      expected: setting.count,
      crcPass: crc.size,
      exact: exact.size,
      corrupted,
      airtimeMs: tx.airtimeMs(setting.protocol, setting.frameBytes),
      snrDb,
    };
  } finally {
    tx.dispose();
    rx.dispose();
  }
}
