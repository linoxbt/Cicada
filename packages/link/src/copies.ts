// Control frames carry a copy number in `seq` (A16).
//
// In a given room, the same bytes make the same sound, and the room's echoes and dead spots
// treat it the same way each time: a frame that failed once tends to fail on every identical
// copy (the simulated Gate D found an END lost 16 times in a row while every other frame got
// through). Statements and RPC bodies vary by switching encoding (codec A or raw). Control
// frames have no payload encoding to switch, but their `seq` byte is otherwise always 0 and
// neither engine reads it, so each copy of the same control frame takes the next value of a
// counter instead. The frame layout does not change; only the bytes, and so the sound, do.

import { type Frame, FrameType } from "@cicada/protocol";

/** Types whose `seq` carries no meaning, so a copy number can go there. */
export const COPY_NUMBERED = new Set<number>([FrameType.HELLO, FrameType.HELLO_ACK, FrameType.END, FrameType.ACK, FrameType.NACK, FrameType.ERROR]);

export class CopyCounter {
  private counts = new Map<string, number>();

  /** The frame as it should go on the air: control frames get the next copy number in `seq`. */
  stamp(f: Frame): Frame {
    if (!COPY_NUMBERED.has(f.type)) return f;
    const key = `${f.session}:${f.type}:${f.msgId}`;
    const n = this.counts.get(key) ?? 0;
    this.counts.set(key, n + 1);
    if (this.counts.size > 512) this.counts.delete(this.counts.keys().next().value!); // keep it bounded
    return { ...f, seq: n % 256 };
  }
}
