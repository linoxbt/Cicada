// Pure logic for the Dec 12 audio spike (SPEC §11): spike frame format, CRC-8,
// sweep planning, receiver statistics and CSV export. No DOM, no audio, no ggwave,
// so all of it is unit-tested in Node.
//
// The spike frame is a measurement format only. It is NOT Cicada's wire protocol
// (SPEC §9); it exists so the receiver can work out, from the frame alone, which
// setting it belongs to and whether every byte arrived intact.
//
//   byte 0      magic 0xC1
//   byte 1      runId           random per sweep
//   byte 2      settingId       index into the sweep plan
//   byte 3      index           frame number within the setting
//   byte 4      count           frames sent for this setting
//   byte 5      flags           bits 0-2 protocol (index into PROTOCOLS), bit 3 DSS,
//                               bit 4 kind (0 random, 1 binary), bits 5-7 zero
//   byte 6      volume          1-100
//   byte 7      gap             inter-frame gap in units of 10 ms
//   8 … n-2     payload         random: PRNG(runId, settingId, index); binary: 128 sequential byte values
//   n-1         crc             CRC-8, poly 0x07, init 0x00, over bytes 0 … n-2

export const MAGIC = 0xc1;
export const HEADER_BYTES = 8;
export const CRC_BYTES = 1;
/** ggwave's variable-length limit (kMaxLengthVariable). ggwave does not enforce it on encode. */
export const GGWAVE_MAX_BYTES = 140;
/** Smallest spike frame: header, one payload byte, CRC. */
export const MIN_FRAME_BYTES = HEADER_BYTES + 1 + CRC_BYTES;
/** Binary-safety frames carry 128 sequential byte values; two of them cover 0-255. */
export const BINARY_PAYLOAD_BYTES = 128;
export const BINARY_FRAME_BYTES = HEADER_BYTES + BINARY_PAYLOAD_BYTES + CRC_BYTES;

export const AUDIBLE_PROTOCOLS = ["AUDIBLE_NORMAL", "AUDIBLE_FAST", "AUDIBLE_FASTEST"] as const;
/** Gate A's fallback (SPEC §17): the same modulation above most speech and room noise. */
export const ULTRASOUND_PROTOCOLS = ["ULTRASOUND_NORMAL", "ULTRASOUND_FAST", "ULTRASOUND_FASTEST"] as const;
/** Order matters: a protocol's index here is what the frame's flags carry. */
export const PROTOCOLS = [...AUDIBLE_PROTOCOLS, ...ULTRASOUND_PROTOCOLS] as const;

/**
 * A receiver listens to one band. Listening to both costs reliability: with no air, 36 of 1,920
 * frames were lost listening to all six protocols against 27 listening to one band, the same as
 * listening to the single protocol under test (Dec 12). Production listens to one protocol.
 */
export type Band = "audible" | "ultrasound";
export const BAND_PROTOCOLS: Readonly<Record<Band, readonly SpikeProtocol[]>> = {
  audible: AUDIBLE_PROTOCOLS,
  ultrasound: ULTRASOUND_PROTOCOLS,
};
export const bandOf = (p: SpikeProtocol): Band => (p.startsWith("ULTRASOUND_") ? "ultrasound" : "audible");
export type SpikeProtocol = (typeof PROTOCOLS)[number];

const FLAG_PROTOCOL = 0x07;
const FLAG_DSS = 0x08;
const FLAG_BINARY = 0x10;
const FLAG_RESERVED = 0xe0;

/** Short label for tables and logs: "fast", "ultra fast". */
export function protocolLabel(p: SpikeProtocol): string {
  return p.replace("AUDIBLE_", "").replace("ULTRASOUND_", "ultra ").toLowerCase();
}

export const SPEC_FRAME_SIZES = [20, 60, 120] as const;

export type FrameKind = "random" | "binary";

export interface SpikeHeader {
  runId: number;
  settingId: number;
  index: number;
  count: number;
  protocol: SpikeProtocol;
  dss: boolean;
  kind: FrameKind;
  volume: number;
  gapMs: number;
}

// ---------------------------------------------------------------------------
// CRC-8 (poly 0x07, init 0x00, no reflection, no final XOR; check("123456789") = 0xF4)

const CRC8_TABLE: Uint8Array = (() => {
  const table = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let bit = 0; bit < 8; bit++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
    table[i] = c;
  }
  return table;
})();

export function crc8(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0;
  for (let i = start; i < end; i++) crc = CRC8_TABLE[(crc ^ (bytes[i] as number)) & 0xff] as number;
  return crc;
}

// ---------------------------------------------------------------------------
// Deterministic payloads, so the receiver can check every byte, not just the CRC.

function seedFor(runId: number, settingId: number, index: number): number {
  // Mix the three ids into a non-zero 32-bit seed (xorshift must not start at 0).
  let h = 0x811c9dc5;
  for (const v of [runId, settingId, index]) {
    h ^= v & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h === 0 ? 0x9e3779b9 : h;
}

export function expectedPayload(h: Pick<SpikeHeader, "runId" | "settingId" | "index" | "kind">, length: number): Uint8Array {
  const out = new Uint8Array(length);
  if (h.kind === "binary") {
    const base = h.index === 0 ? 0 : 128;
    for (let i = 0; i < length; i++) out[i] = (base + i) & 0xff;
    return out;
  }
  let x = seedFor(h.runId, h.settingId, h.index);
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Frame build / parse

function assertByte(name: string, v: number, min = 0, max = 255): void {
  if (!Number.isInteger(v) || v < min || v > max) throw new RangeError(`${name} must be an integer in ${min}..${max}, got ${v}`);
}

export function buildFrame(h: SpikeHeader, frameBytes: number): Uint8Array {
  assertByte("runId", h.runId);
  assertByte("settingId", h.settingId);
  assertByte("count", h.count, 1);
  assertByte("index", h.index, 0, h.count - 1);
  assertByte("volume", h.volume, 1, 100);
  assertByte("gapMs/10", Math.round(h.gapMs / 10));
  if (!Number.isInteger(frameBytes) || frameBytes < MIN_FRAME_BYTES || frameBytes > GGWAVE_MAX_BYTES) {
    throw new RangeError(`frameBytes must be in ${MIN_FRAME_BYTES}..${GGWAVE_MAX_BYTES}, got ${frameBytes}`);
  }
  if (h.kind === "binary") {
    if (frameBytes !== BINARY_FRAME_BYTES) throw new RangeError(`binary frames are exactly ${BINARY_FRAME_BYTES} bytes`);
    if (h.count !== 2) throw new RangeError("a binary setting has exactly 2 frames");
  }
  const f = new Uint8Array(frameBytes);
  f[0] = MAGIC;
  f[1] = h.runId;
  f[2] = h.settingId;
  f[3] = h.index;
  f[4] = h.count;
  f[5] = PROTOCOLS.indexOf(h.protocol) | (h.dss ? FLAG_DSS : 0) | (h.kind === "binary" ? FLAG_BINARY : 0);
  f[6] = h.volume;
  f[7] = Math.round(h.gapMs / 10);
  f.set(expectedPayload(h, frameBytes - HEADER_BYTES - CRC_BYTES), HEADER_BYTES);
  f[frameBytes - 1] = crc8(f, 0, frameBytes - 1);
  return f;
}

export type ParseFailure = "short" | "long" | "crc" | "magic" | "fields";

export type ParsedFrame =
  | { ok: true; header: SpikeHeader; frameBytes: number; exact: boolean }
  | { ok: false; reason: ParseFailure; frameBytes: number };

export function parseFrame(bytes: Uint8Array): ParsedFrame {
  const n = bytes.length;
  if (n < MIN_FRAME_BYTES) return { ok: false, reason: "short", frameBytes: n };
  if (n > GGWAVE_MAX_BYTES) return { ok: false, reason: "long", frameBytes: n };
  if (crc8(bytes, 0, n - 1) !== bytes[n - 1]) return { ok: false, reason: "crc", frameBytes: n };
  if (bytes[0] !== MAGIC) return { ok: false, reason: "magic", frameBytes: n };
  const flags = bytes[5] as number;
  const protocol = PROTOCOLS[flags & FLAG_PROTOCOL];
  const count = bytes[4] as number;
  const index = bytes[3] as number;
  const kind: FrameKind = flags & FLAG_BINARY ? "binary" : "random";
  if (!protocol || count === 0 || index >= count || (flags & FLAG_RESERVED) !== 0) return { ok: false, reason: "fields", frameBytes: n };
  if (kind === "binary" && (n !== BINARY_FRAME_BYTES || count !== 2)) return { ok: false, reason: "fields", frameBytes: n };
  const header: SpikeHeader = {
    runId: bytes[1] as number,
    settingId: bytes[2] as number,
    index,
    count,
    protocol,
    dss: (flags & FLAG_DSS) !== 0,
    kind,
    volume: bytes[6] as number,
    gapMs: (bytes[7] as number) * 10,
  };
  const want = expectedPayload(header, n - HEADER_BYTES - CRC_BYTES);
  let exact = true;
  for (let i = 0; i < want.length; i++) {
    if (bytes[HEADER_BYTES + i] !== want[i]) {
      exact = false;
      break;
    }
  }
  return { ok: true, header, frameBytes: n, exact };
}

// ---------------------------------------------------------------------------
// Sweep planning (sender)

export interface SweepOptions {
  runId: number;
  protocols: readonly SpikeProtocol[];
  dss: boolean;
  frameSizes: readonly number[];
  volume: number;
  framesPerSetting: number;
  gapMs: number;
  includeBinary: boolean;
}

export interface PlannedSetting {
  settingId: number;
  protocol: SpikeProtocol;
  dss: boolean;
  kind: FrameKind;
  frameBytes: number;
  volume: number;
  gapMs: number;
  count: number;
}

export function planSweep(o: SweepOptions): PlannedSetting[] {
  if (o.protocols.length === 0) throw new RangeError("choose at least one protocol");
  if (o.frameSizes.length === 0 && !o.includeBinary) throw new RangeError("choose at least one frame size");
  assertByte("framesPerSetting", o.framesPerSetting, 1);
  const plan: PlannedSetting[] = [];
  for (const protocol of o.protocols) {
    for (const frameBytes of o.frameSizes) {
      plan.push({ settingId: plan.length, protocol, dss: o.dss, kind: "random", frameBytes, volume: o.volume, gapMs: o.gapMs, count: o.framesPerSetting });
    }
    if (o.includeBinary) {
      plan.push({ settingId: plan.length, protocol, dss: o.dss, kind: "binary", frameBytes: BINARY_FRAME_BYTES, volume: o.volume, gapMs: o.gapMs, count: 2 });
    }
  }
  if (plan.length > 256) throw new RangeError(`sweep has ${plan.length} settings; the frame format allows 256`);
  // Validate every frame up front so a bad sweep fails before any audio plays.
  for (const s of plan) buildFrame({ ...s, runId: o.runId, index: 0 }, s.frameBytes);
  return plan;
}

export function framesOf(runId: number, s: PlannedSetting): Uint8Array[] {
  return Array.from({ length: s.count }, (_, index) => buildFrame({ ...s, runId, index }, s.frameBytes));
}

// ---------------------------------------------------------------------------
// Receiver statistics

/** Which ggwave decoder produced the bytes: the page runs a plain one and a DSS one side by side. */
export type Decoder = "plain" | "dss";

export interface ReceivedFrame {
  tMs: number;
  decoder: Decoder;
  frameBytes: number;
  result: "ok" | ParseFailure;
  duplicate: boolean;
  exact: boolean;
  /**
   * A rejected decode from one decoder in the same chunk where the other decoder produced a valid
   * frame. A decoder in the wrong DSS mode turns every frame into scrambled bytes of the right
   * length that ggwave's own error correction accepts (measured Dec 11), so these are expected
   * and are not counted as corruption.
   */
  shadow: boolean;
  header: SpikeHeader | null;
}

export interface SettingSummary {
  runId: number;
  settingId: number;
  protocol: SpikeProtocol;
  dss: boolean;
  kind: FrameKind;
  frameBytes: number;
  volume: number;
  gapMs: number;
  expected: number;
  crcPass: number;
  exact: number;
  successRate: number;
  /** Exact airtime for one frame of this size and protocol, from the waveform length. */
  airtimeMs: number | null;
  /** frameBytes × successRate / (airtime + gap): bytes delivered per second of channel time. */
  effectiveBytesPerSec: number | null;
  /** Mean spacing of received frames, from first to last received index; a sanity check on airtime + gap. */
  observedMsPerFrame: number | null;
}

/** Returns exact airtime in ms for one frame, or null if unknown. */
export type AirtimeFn = (protocol: SpikeProtocol, frameBytes: number) => number | null;

const noFailures = (): Record<ParseFailure, number> => ({ short: 0, long: 0, crc: 0, magic: 0, fields: 0 });
const emptyRejections = (): Record<Decoder, Record<ParseFailure, number>> => ({ plain: noFailures(), dss: noFailures() });

export class ReceiverStats {
  private readonly frames: ReceivedFrame[] = [];
  private readonly settings = new Map<string, { header: SpikeHeader; frameBytes: number; seen: Map<number, { tMs: number; exact: boolean }> }>();
  private rejected = emptyRejections();
  private shadows = 0;

  /** Records one decode on its own (a single-decoder receiver). */
  record(bytes: Uint8Array, tMs: number, decoder: Decoder = "plain"): ReceivedFrame {
    return this.recordChunk([{ decoder, bytes }], tMs)[0] as ReceivedFrame;
  }

  /**
   * Records every decode that completed on the same capture chunk. If any of them is a valid
   * frame, the rejected ones are shadows of it (see ReceivedFrame.shadow); otherwise each
   * rejection counts against its decoder.
   */
  recordChunk(decodes: readonly { decoder: Decoder; bytes: Uint8Array }[], tMs: number): ReceivedFrame[] {
    const parsed = decodes.map((d) => ({ decoder: d.decoder, parsed: parseFrame(d.bytes) }));
    const anyValid = parsed.some((p) => p.parsed.ok);
    return parsed.map(({ decoder, parsed: p }) => this.add(p, tMs, decoder, anyValid));
  }

  private add(parsed: ParsedFrame, tMs: number, decoder: Decoder, siblingValid: boolean): ReceivedFrame {
    if (!parsed.ok) {
      if (siblingValid) this.shadows++;
      else this.rejected[decoder][parsed.reason]++;
      const f: ReceivedFrame = {
        tMs, decoder, frameBytes: parsed.frameBytes, result: parsed.reason, duplicate: false, exact: false, shadow: siblingValid, header: null,
      };
      this.frames.push(f);
      return f;
    }
    const { header } = parsed;
    const key = `${header.runId}:${header.settingId}`;
    let s = this.settings.get(key);
    if (!s) {
      s = { header, frameBytes: parsed.frameBytes, seen: new Map() };
      this.settings.set(key, s);
    }
    const duplicate = s.seen.has(header.index);
    if (!duplicate) s.seen.set(header.index, { tMs, exact: parsed.exact });
    const f: ReceivedFrame = { tMs, decoder, frameBytes: parsed.frameBytes, result: "ok", duplicate, exact: parsed.exact, shadow: false, header };
    this.frames.push(f);
    return f;
  }

  /** Rejections that no valid sibling explains: real corruption (or noise), per decoder. */
  get rejectedCounts(): Readonly<Record<Decoder, Readonly<Record<ParseFailure, number>>>> {
    return this.rejected;
  }

  /** Expected scrambled copies from the decoder in the other DSS mode. */
  get shadowCount(): number {
    return this.shadows;
  }

  get frameLog(): readonly ReceivedFrame[] {
    return this.frames;
  }

  summary(airtime: AirtimeFn): SettingSummary[] {
    const out: SettingSummary[] = [];
    for (const { header: h, frameBytes, seen } of this.settings.values()) {
      const crcPass = seen.size;
      const exact = [...seen.values()].filter((v) => v.exact).length;
      const successRate = crcPass / h.count;
      const air = airtime(h.protocol, frameBytes);
      const effective = air === null ? null : (frameBytes * successRate) / ((air + h.gapMs) / 1000);
      const indices = [...seen.keys()].sort((a, b) => a - b);
      let observed: number | null = null;
      if (indices.length >= 2) {
        const first = indices[0] as number;
        const last = indices[indices.length - 1] as number;
        observed = ((seen.get(last)?.tMs ?? 0) - (seen.get(first)?.tMs ?? 0)) / (last - first);
      }
      out.push({
        runId: h.runId,
        settingId: h.settingId,
        protocol: h.protocol,
        dss: h.dss,
        kind: h.kind,
        frameBytes,
        volume: h.volume,
        gapMs: h.gapMs,
        expected: h.count,
        crcPass,
        exact,
        successRate,
        airtimeMs: air,
        effectiveBytesPerSec: effective,
        observedMsPerFrame: observed,
      });
    }
    return out.sort((a, b) => a.runId - b.runId || a.settingId - b.settingId);
  }

  reset(): void {
    this.frames.length = 0;
    this.settings.clear();
    this.rejected = emptyRejections();
    this.shadows = 0;
  }
}

/**
 * Picks the setting the spec asks for (SPEC §11): the best effective bytes per second
 * among random-payload settings with at least 95% success. Null if none qualifies.
 */
export function bestSetting(rows: readonly SettingSummary[], minSuccess = 0.95): SettingSummary | null {
  let best: SettingSummary | null = null;
  for (const r of rows) {
    if (r.kind !== "random" || r.successRate < minSuccess || r.effectiveBytesPerSec === null) continue;
    if (!best || r.effectiveBytesPerSec > (best.effectiveBytesPerSec ?? 0)) best = r;
  }
  return best;
}

// ---------------------------------------------------------------------------
// CSV (RFC 4180)

export type CsvValue = string | number | boolean | null;

function csvCell(v: CsvValue): string {
  if (v === null) return "";
  const s = typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(3)) : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(columns: readonly string[], rows: readonly (readonly CsvValue[])[]): string {
  return [columns, ...rows].map((r) => r.map((c) => csvCell(c)).join(",")).join("\r\n") + "\r\n";
}

export interface RunLabels {
  device: string;
  distance: string;
  room: string;
}

export const SUMMARY_COLUMNS = [
  "device", "distance", "room", "runId", "settingId", "protocol", "dss", "kind", "frameBytes", "volume", "gapMs",
  "expected", "crcPass", "exact", "successPct", "airtimeMs", "effectiveBps", "observedMsPerFrame",
] as const;

export function summaryCsv(labels: RunLabels, rows: readonly SettingSummary[]): string {
  return toCsv(
    SUMMARY_COLUMNS,
    rows.map((r) => [
      labels.device, labels.distance, labels.room, r.runId, r.settingId, r.protocol, r.dss, r.kind, r.frameBytes, r.volume, r.gapMs,
      r.expected, r.crcPass, r.exact, r.successRate * 100, r.airtimeMs, r.effectiveBytesPerSec, r.observedMsPerFrame,
    ]),
  );
}

export const FRAME_COLUMNS = ["device", "distance", "room", "tMs", "decoder", "result", "shadow", "duplicate", "exact", "frameBytes", "runId", "settingId", "index", "protocol", "dss", "kind", "volume"] as const;

export function framesCsv(labels: RunLabels, frames: readonly ReceivedFrame[]): string {
  return toCsv(
    FRAME_COLUMNS,
    frames.map((f) => [
      labels.device, labels.distance, labels.room, f.tMs, f.decoder, f.result, f.shadow, f.duplicate, f.exact, f.frameBytes,
      f.header?.runId ?? null, f.header?.settingId ?? null, f.header?.index ?? null, f.header?.protocol ?? null,
      f.header?.dss ?? null, f.header?.kind ?? null, f.header?.volume ?? null,
    ]),
  );
}

export interface SentFrame {
  tMs: number;
  runId: number;
  settingId: number;
  index: number;
  protocol: SpikeProtocol;
  dss: boolean;
  kind: FrameKind;
  frameBytes: number;
  volume: number;
  airtimeMs: number;
}

export const SENT_COLUMNS = ["device", "tMs", "runId", "settingId", "index", "protocol", "dss", "kind", "frameBytes", "volume", "airtimeMs"] as const;

export function sentCsv(device: string, frames: readonly SentFrame[]): string {
  return toCsv(
    SENT_COLUMNS,
    frames.map((f) => [device, f.tMs, f.runId, f.settingId, f.index, f.protocol, f.dss, f.kind, f.frameBytes, f.volume, f.airtimeMs]),
  );
}
