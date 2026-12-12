// Typed wrapper around ggwave 0.4.0 for the spike. Works in Node (tests) and in the browser.
// It enforces the rules that are easy to get wrong (SPEC §5, §11, A9):
//  - copy encode/decode results at once: they are views into WebAssembly memory;
//  - decoded payloads are signed Int8Array views: expose them as Uint8Array;
//  - ggwave does not reject payloads over 140 bytes: we do;
//  - receive-protocol toggles are global and only apply to instances created afterwards;
//  - capture must be fed in chunks of samplesPerFrame × rate / 48 kHz (941 at 44.1 kHz);
//    fixed 1024-sample chunks decode nothing at 44.1 kHz (measured Dec 11);
//  - at most 4 instances may be alive at once: a 5th init() aborts the whole WebAssembly
//    module, unrecoverably (measured Dec 11), so we refuse it with a normal error instead.
// Phase 4 promotes this file into packages/transport-audio.

import factory, { type GgwaveInstance, type GgwaveModule, type GgwaveProtocolName } from "ggwave";
import { GGWAVE_MAX_BYTES, type SpikeProtocol } from "./core";

let modulePromise: Promise<GgwaveModule> | null = null;

/** Live-instance ceiling for ggwave 0.4.0: the 5th concurrent init() aborts the module. */
export const MAX_LIVE_MODEMS = 4;
const live = new WeakMap<GgwaveModule, number>();

export function liveModems(gg: GgwaveModule): number {
  return live.get(gg) ?? 0;
}

/** Loads the ggwave module once. Its per-encode printf ("n = …") is silenced. */
export function loadGgwave(): Promise<GgwaveModule> {
  modulePromise ??= factory({ print: () => {}, printErr: () => {} }).then((gg) => {
    gg.disableLog();
    return gg;
  });
  return modulePromise;
}

const protocolKey = (p: SpikeProtocol): GgwaveProtocolName => `GGWAVE_PROTOCOL_${p}`;

/** Every protocol key on the enum; filters out the Emscripten `values` key. */
export function allProtocolKeys(gg: GgwaveModule): GgwaveProtocolName[] {
  return Object.keys(gg.ProtocolId).filter((k): k is GgwaveProtocolName => k.startsWith("GGWAVE_PROTOCOL_"));
}

export interface ModemOptions {
  /** The AudioContext sample rate (Android may not honour a requested 48 kHz). */
  sampleRate: number;
  dss: boolean;
  /** Protocols this instance decodes. Encoding works with any protocol. */
  rxProtocols: readonly SpikeProtocol[];
}

export interface Modem {
  readonly sampleRate: number;
  readonly dss: boolean;
  readonly samplesPerFrame: number;
  /** Samples per decode() call at this sample rate; the capture worklet must post chunks of this size. */
  readonly captureChunk: number;
  /** Float32 samples at `sampleRate`, ready for an AudioBuffer. */
  encode(payload: Uint8Array, protocol: SpikeProtocol, volume: number): Float32Array<ArrayBuffer>;
  /** Feed captured samples; returns a payload when one completes, else null. */
  decode(samples: Float32Array): Uint8Array | null;
  /** Exact airtime of one transmission of `payloadBytes` bytes, in ms (cached). */
  airtimeMs(protocol: SpikeProtocol, payloadBytes: number): number;
  dispose(): void;
}

export function createModem(gg: GgwaveModule, o: ModemOptions): Modem {
  if (o.rxProtocols.length === 0) throw new RangeError("rxProtocols must not be empty");
  if (liveModems(gg) >= MAX_LIVE_MODEMS) {
    throw new Error(`ggwave allows ${MAX_LIVE_MODEMS} live instances; dispose one before creating another`);
  }
  // Global toggles, set immediately before init so this instance gets exactly this set.
  for (const k of allProtocolKeys(gg)) gg.rxToggleProtocol(gg.ProtocolId[k], 0);
  for (const p of o.rxProtocols) gg.rxToggleProtocol(gg.ProtocolId[protocolKey(p)], 1);

  const params = gg.getDefaultParameters();
  params.sampleRateInp = o.sampleRate;
  params.sampleRateOut = o.sampleRate;
  params.operatingMode = gg.GGWAVE_OPERATING_MODE_RX_AND_TX | (o.dss ? gg.GGWAVE_OPERATING_MODE_USE_DSS : 0);
  const instance: GgwaveInstance = gg.init(params);
  if (instance < 0) throw new Error(`ggwave init failed (${instance})`);
  live.set(gg, liveModems(gg) + 1);
  const samplesPerFrame = params.samplesPerFrame;
  // ggwave works internally at params.sampleRate (48 kHz) and expects each decode() call to
  // carry one internal frame's worth of input at the capture rate.
  const captureChunk = Math.round((samplesPerFrame * o.sampleRate) / params.sampleRate);
  const airtimeCache = new Map<string, number>();
  let disposed = false;

  const assertLive = () => {
    if (disposed) throw new Error("modem disposed");
  };

  const encode = (payload: Uint8Array, protocol: SpikeProtocol, volume: number): Float32Array<ArrayBuffer> => {
    assertLive();
    if (payload.length === 0 || payload.length > GGWAVE_MAX_BYTES) {
      throw new RangeError(`payload must be 1..${GGWAVE_MAX_BYTES} bytes, got ${payload.length}`);
    }
    if (!Number.isInteger(volume) || volume < 1 || volume > 100) throw new RangeError(`volume must be 1..100, got ${volume}`);
    const view = gg.encode(instance, payload, gg.ProtocolId[protocolKey(protocol)], volume);
    const copy = view.slice(); // copy out of WebAssembly memory before anything else runs
    return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
  };

  return {
    sampleRate: o.sampleRate,
    dss: o.dss,
    samplesPerFrame,
    captureChunk,
    encode,
    decode(samples: Float32Array): Uint8Array | null {
      assertLive();
      const bytes = new Int8Array(samples.buffer, samples.byteOffset, samples.byteLength);
      const out = gg.decode(instance, bytes);
      if (out.length === 0) return null;
      const copy = out.slice();
      return new Uint8Array(copy.buffer, copy.byteOffset, copy.length);
    },
    airtimeMs(protocol: SpikeProtocol, payloadBytes: number): number {
      const key = `${protocol}:${payloadBytes}`;
      let ms = airtimeCache.get(key);
      if (ms === undefined) {
        ms = (encode(new Uint8Array(payloadBytes), protocol, 10).length / o.sampleRate) * 1000;
        airtimeCache.set(key, ms);
      }
      return ms;
    },
    dispose(): void {
      if (!disposed) {
        disposed = true;
        gg.free(instance);
        live.set(gg, liveModems(gg) - 1);
      }
    },
  };
}

/**
 * Feeds a whole waveform through `decode` in capture-sized chunks, then trailing silence
 * so the end marker is seen. Used by tests and the in-page self-test (no audio involved).
 */
export function decodeWaveform(modem: Modem, wave: Float32Array, silenceFrames = 64): Uint8Array[] {
  const n = modem.captureChunk;
  const found: Uint8Array[] = [];
  const total = wave.length + silenceFrames * n;
  for (let i = 0; i < total; i += n) {
    const chunk = new Float32Array(n);
    if (i < wave.length) chunk.set(wave.subarray(i, Math.min(i + n, wave.length)));
    const out = modem.decode(chunk);
    if (out) found.push(out);
  }
  return found;
}

