// The four audio settings chosen at Gate A (SPEC §11, A12), read from CICADA_* variables.
// The server reads them from .env and reports them in /api/health; the phone, which is
// offline, gets them at build time (Vite exposes CICADA_* to the client) or from its URL.
// No ggwave import here, so the server can use this file without loading WebAssembly.

import { GGWAVE_MAX_BYTES, type Protocol, isProtocol } from "./protocols";

export interface AudioConfig {
  protocol: Protocol;
  /** ggwave's direct-sequence spreading. Both ends must agree (A11). */
  dss: boolean;
  /** ggwave volume, 1–100. */
  volume: number;
  /** FRAME_MAX: the largest frame, header and CRC included. */
  frameMax: number;
}

/** Simulated Gate A (docs/BENCHMARKS.md §3b): AUDIBLE_FAST, DSS on, volume 25, 120 B. */
export const DEFAULT_AUDIO_CONFIG: AudioConfig = { protocol: "AUDIBLE_FAST", dss: true, volume: 25, frameMax: 120 };

export type EnvLike = Readonly<Record<string, string | undefined>>;

/**
 * Parses CICADA_PROTOCOL, CICADA_DSS (on|off), CICADA_VOLUME and CICADA_FRAME_MAX. Missing
 * values take the default; a value that is present but invalid is an error, so a typo in .env
 * fails loudly instead of silently running a different protocol than the other device.
 */
export function audioConfigFrom(env: EnvLike, base: AudioConfig = DEFAULT_AUDIO_CONFIG): AudioConfig {
  const text = (k: string) => {
    const v = env[k]?.trim();
    return v ? v : undefined;
  };
  const out = { ...base };
  const protocol = text("CICADA_PROTOCOL");
  if (protocol !== undefined) {
    const p = protocol.toUpperCase();
    if (!isProtocol(p)) throw new Error(`CICADA_PROTOCOL must be one of AUDIBLE_/ULTRASOUND_ NORMAL, FAST, FASTEST; got "${protocol}"`);
    out.protocol = p;
  }
  const dss = text("CICADA_DSS");
  if (dss !== undefined) {
    if (!/^(on|off)$/i.test(dss)) throw new Error(`CICADA_DSS must be on or off; got "${dss}"`);
    out.dss = dss.toLowerCase() === "on";
  }
  const volume = text("CICADA_VOLUME");
  if (volume !== undefined) {
    const v = Number(volume);
    if (!Number.isInteger(v) || v < 1 || v > 100) throw new Error(`CICADA_VOLUME must be an integer 1-100; got "${volume}"`);
    out.volume = v;
  }
  const frameMax = text("CICADA_FRAME_MAX");
  if (frameMax !== undefined) {
    const v = Number(frameMax);
    if (!Number.isInteger(v) || v < 20 || v > GGWAVE_MAX_BYTES) throw new Error(`CICADA_FRAME_MAX must be an integer 20-${GGWAVE_MAX_BYTES}; got "${frameMax}"`);
    out.frameMax = v;
  }
  return out;
}

/** The same settings from a URL query (?protocol=, ?dss=, ?volume=, ?frameMax=), over `base`. */
export function audioConfigFromQuery(search: string, base: AudioConfig): AudioConfig {
  const q = new URLSearchParams(search);
  const pick = (k: string) => q.get(k) ?? undefined;
  return audioConfigFrom(
    { CICADA_PROTOCOL: pick("protocol"), CICADA_DSS: pick("dss"), CICADA_VOLUME: pick("volume"), CICADA_FRAME_MAX: pick("frameMax") },
    base,
  );
}
