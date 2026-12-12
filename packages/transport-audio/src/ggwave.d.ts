// Type declarations for ggwave 0.4.0, written from the package's own bindings source
// (node_modules/ggwave/emscripten.cpp) and checked against the runtime on Dec 11, 2026.
// The npm package ships no types.

declare module "ggwave" {
  /** An Emscripten enum value. Pass the object itself to the API, not `.value`. */
  export interface GgwaveEnumValue {
    readonly value: number;
  }

  export type GgwaveProtocolName =
    | "GGWAVE_PROTOCOL_AUDIBLE_NORMAL"
    | "GGWAVE_PROTOCOL_AUDIBLE_FAST"
    | "GGWAVE_PROTOCOL_AUDIBLE_FASTEST"
    | "GGWAVE_PROTOCOL_ULTRASOUND_NORMAL"
    | "GGWAVE_PROTOCOL_ULTRASOUND_FAST"
    | "GGWAVE_PROTOCOL_ULTRASOUND_FASTEST"
    | "GGWAVE_PROTOCOL_DT_NORMAL"
    | "GGWAVE_PROTOCOL_DT_FAST"
    | "GGWAVE_PROTOCOL_DT_FASTEST";

  /**
   * Enum object. Besides one key per protocol it also has a `values` key (an
   * Emscripten detail), so never iterate it with Object.values().
   */
  export type GgwaveProtocolIdEnum = { readonly [K in GgwaveProtocolName]: GgwaveEnumValue } & {
    readonly values: Readonly<Record<number, GgwaveEnumValue>>;
  };

  export interface GgwaveParameters {
    payloadLength: number;
    sampleRateInp: number;
    sampleRateOut: number;
    sampleRate: number;
    samplesPerFrame: number;
    soundMarkerThreshold: number;
    sampleFormatInp: GgwaveEnumValue;
    sampleFormatOut: GgwaveEnumValue;
    operatingMode: number;
  }

  /** Opaque instance handle returned by init(). */
  export type GgwaveInstance = number;

  export interface GgwaveModule {
    readonly ProtocolId: GgwaveProtocolIdEnum;
    readonly GGWAVE_OPERATING_MODE_RX: number;
    readonly GGWAVE_OPERATING_MODE_TX: number;
    readonly GGWAVE_OPERATING_MODE_RX_AND_TX: number;
    readonly GGWAVE_OPERATING_MODE_TX_ONLY_TONES: number;
    readonly GGWAVE_OPERATING_MODE_USE_DSS: number;

    getDefaultParameters(): GgwaveParameters;
    init(parameters: GgwaveParameters): GgwaveInstance;
    free(instance: GgwaveInstance): void;

    /**
     * Returns a view into WebAssembly memory holding 32-bit float samples as bytes.
     * The next call overwrites it: copy with .slice() immediately.
     * Does not reject payloads over 140 bytes; callers must enforce the limit.
     */
    encode(instance: GgwaveInstance, data: Uint8Array | Int8Array, protocolId: GgwaveEnumValue, volume: number): Int8Array;

    /**
     * Feeds captured samples (float32 as bytes). Returns a signed view of the decoded
     * payload, or a zero-length view when nothing completed. Copy with .slice().
     */
    decode(instance: GgwaveInstance, samples: Int8Array): Int8Array;

    disableLog(): void;
    enableLog(): void;
    /** Global setting: applies to instances created by later init() calls. */
    rxToggleProtocol(protocolId: GgwaveEnumValue, state: 0 | 1): void;
    txToggleProtocol(protocolId: GgwaveEnumValue, state: 0 | 1): void;
  }

  /** Emscripten module overrides accepted by the factory. */
  export interface GgwaveModuleOverrides {
    print?: (text: string) => void;
    printErr?: (text: string) => void;
  }

  const factory: (overrides?: GgwaveModuleOverrides) => Promise<GgwaveModule>;
  export default factory;
}
