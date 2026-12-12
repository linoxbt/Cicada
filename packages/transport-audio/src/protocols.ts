// The ggwave protocols Cicada can use (SPEC §11, A12). Order matters: a protocol's index in
// PROTOCOLS is the protocolId carried in HELLO, and the spike's frame flags use the same order.

/** ggwave's hard payload limit per transmission. */
export const GGWAVE_MAX_BYTES = 140;

export const AUDIBLE_PROTOCOLS = ["AUDIBLE_NORMAL", "AUDIBLE_FAST", "AUDIBLE_FASTEST"] as const;
/** Gate A's fallback (SPEC §17): the same modulation above most speech and room noise. */
export const ULTRASOUND_PROTOCOLS = ["ULTRASOUND_NORMAL", "ULTRASOUND_FAST", "ULTRASOUND_FASTEST"] as const;
export const PROTOCOLS = [...AUDIBLE_PROTOCOLS, ...ULTRASOUND_PROTOCOLS] as const;
export type Protocol = (typeof PROTOCOLS)[number];

/**
 * A receiver listens to one band. Listening to both costs reliability: with no air, 36 of 1,920
 * frames were lost listening to all six protocols against 27 listening to one band, the same as
 * listening to the single protocol under test (Dec 12). Production listens to one protocol.
 */
export type Band = "audible" | "ultrasound";
export const BAND_PROTOCOLS: Readonly<Record<Band, readonly Protocol[]>> = {
  audible: AUDIBLE_PROTOCOLS,
  ultrasound: ULTRASOUND_PROTOCOLS,
};
export const bandOf = (p: Protocol): Band => (p.startsWith("ULTRASOUND_") ? "ultrasound" : "audible");

/**
 * Where each band's energy sits, measured from ggwave's waveforms (Dec 12): audible frames at
 * about 1.9–7.8 kHz, ultrasound frames at 13.6–19.4 kHz. Busy detection listens here only, so
 * low-frequency room noise and most speech energy do not count as a busy channel.
 */
export const BAND_HZ: Readonly<Record<Band, readonly [number, number]>> = {
  audible: [1800, 8000],
  ultrasound: [13_000, 20_000],
};

export function isProtocol(name: string): name is Protocol {
  return (PROTOCOLS as readonly string[]).includes(name);
}

/** The protocolId sent in HELLO. */
export function protocolId(p: Protocol): number {
  return PROTOCOLS.indexOf(p);
}

/** Short label for tables and logs: "fast", "ultra fast". */
export function protocolLabel(p: Protocol): string {
  return p.replace("AUDIBLE_", "").replace("ULTRASOUND_", "ultra ").toLowerCase();
}
