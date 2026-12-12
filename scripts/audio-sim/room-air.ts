// The room of channel.ts as a live, two-way medium for SharedAir (packages/transport-audio):
// what one device plays reaches the other across the table, and its own microphone a hand's
// width away, with the speaker's response, the room's reverberation, the microphone's
// response, and the two devices' clock mismatch. Each microphone also hears the room's
// background noise and its own hiss.
//
// One simplification, stated: the phone's replies travel back through the same speaker and
// microphone profile as the laptop's frames. A phone speaker is smaller than a laptop's but
// is held closer to its own top edge; the replies are short (ACK, NACK, actions), and the
// sweep in docs/BENCHMARKS.md bounds what a weaker speaker costs.

import type { AirDevice, AirNoise, AirPath } from "@cicada/transport-audio/air";
import { LIVING_ROOM, NOISE_SPL, SOURCE_RATE, type Scenario, micFilters, rirFor, speakerFilters, splToRms } from "./channel";
import { applyBiquads, babbleNoise, convolve, pinkNoise, resample, rng, setRms, whiteNoise } from "./dsp";

/** A device's own microphone sits about this far from its speaker. */
export const OWN_MIC_DISTANCE_M = 0.15;

export interface RoomAirOptions {
  scenario: Scenario;
  /**
   * Digital RMS of a ggwave transmission while it sounds, at the configured volume: the level
   * that maps to the scenario's dB SPL at 1 m.
   */
  signalRms: number;
  seed: number;
}

/** Path and noise for a SharedAir that behaves like the scenario's room. */
export function roomAir(opts: RoomAirOptions): { path: AirPath; noise: AirNoise } {
  const { scenario: s, signalRms, seed } = opts;
  const room = s.acoustics ?? LIVING_ROOM;
  const level = s.signalSplAt1m ?? s.devices.signalSplAt1m;
  const gain = splToRms(level) / signalRms;
  const speaker = speakerFilters(s.devices);
  // Each ordered pair of devices has its own clock mismatch, the same for every transmission.
  const ppm = new Map<string, number>();
  const r = rng(seed);
  const ppmOf = (from: AirDevice, to: AirDevice) => {
    if (from.id === to.id) return 0; // a device's speaker and microphone share its clock
    const k = `${from.id}>${to.id}`;
    let v = ppm.get(k);
    if (v === undefined) {
      v = (r() < 0.5 ? -1 : 1) * s.devices.clockPpm;
      ppm.set(k, v);
    }
    return v;
  };

  const path: AirPath = (from, to, wave) => {
    // 1. Speaker, at 48 kHz (both apps request it; resampled first if a device did not get it).
    const air = from.sampleRate === SOURCE_RATE ? Float32Array.from(wave) : resample(wave, SOURCE_RATE / from.sampleRate);
    applyBiquads(air, speaker);
    for (let i = 0; i < air.length; i++) air[i] = (air[i] as number) * gain;
    // 2. Room and distance.
    const d = from.id === to.id ? OWN_MIC_DISTANCE_M : s.distanceM;
    const atMic = convolve(air, rirFor(room, d));
    // 3. Microphone response, then the listener's clock.
    applyBiquads(atMic, micFilters(s.devices));
    const ratio = (to.sampleRate / SOURCE_RATE) * (1 + ppmOf(from, to) / 1e6);
    return ratio === 1 ? atMic : resample(atMic, ratio);
  };

  // Background noise in 4 s blocks per listener: room noise plus microphone hiss, filtered by
  // the microphone, at the listener's own sample rate.
  const BLOCK_S = 4;
  const streams = new Map<string, { buf: Float32Array; at: number; r: () => number }>();
  const noise: AirNoise = (to, n) => {
    let st = streams.get(to.id);
    if (!st) {
      st = { buf: new Float32Array(0), at: 0, r: rng((seed * 31 + to.id.length * 7919 + to.id.charCodeAt(0)) >>> 0) };
      streams.set(to.id, st);
    }
    const out = new Float32Array(n);
    let filled = 0;
    while (filled < n) {
      if (st.at >= st.buf.length) {
        const len = Math.round(BLOCK_S * to.sampleRate);
        const bg = s.noise === "quiet" ? pinkNoise(len, st.r) : babbleNoise(len, to.sampleRate, st.r);
        setRms(bg, splToRms(NOISE_SPL[s.noise]));
        const hiss = whiteNoise(len, st.r);
        setRms(hiss, splToRms(s.devices.mic.selfNoiseSpl));
        for (let i = 0; i < len; i++) bg[i] = (bg[i] as number) + (hiss[i] as number);
        applyBiquads(bg, micFilters(s.devices, to.sampleRate));
        st.buf = bg;
        st.at = 0;
      }
      const take = Math.min(n - filled, st.buf.length - st.at);
      out.set(st.buf.subarray(st.at, st.at + take), filled);
      st.at += take;
      filled += take;
    }
    return out;
  };

  return { path, noise };
}
