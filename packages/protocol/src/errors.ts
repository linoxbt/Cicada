// Protocol error codes carried in ERROR frames (SPEC §9), and the exception the encoder
// throws when a caller asks for something the wire cannot carry.

export const ErrorCode = {
  LIBRARY_MISMATCH: 0x01,
  DICTIONARY_MISMATCH: 0x02,
  PROGRAM_HASH_MISMATCH: 0x03,
  STATEMENT_TOO_LARGE: 0x04,
  UNKNOWN_TOOL: 0x05,
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export class ProtocolError extends Error {
  override readonly name = "ProtocolError";
  /** The wire error code when one applies, so the caller can send it as an ERROR frame. */
  readonly code: ErrorCode | null;
  constructor(message: string, code: ErrorCode | null = null) {
    super(message);
    this.code = code;
  }
}
