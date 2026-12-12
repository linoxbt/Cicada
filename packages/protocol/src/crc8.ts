// CRC-8 over a frame's header and payload (SPEC §9): polynomial 0x07, init 0x00, no
// reflection, no final XOR. This is the CRC-8/SMBUS parameter set; "123456789" gives 0xF4.

const TABLE = (() => {
  const t = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let b = 0; b < 8; b++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
    t[i] = c;
  }
  return t;
})();

/** CRC-8 of `bytes[start, end)`. */
export function crc8(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0;
  for (let i = start; i < end; i++) c = TABLE[c ^ bytes[i]!]!;
  return c;
}
