// The Transport interface (SPEC §11). Audio, loopback and BroadcastChannel links all
// implement it, so the sender and receiver never know which one carries their frames.

export interface Transport {
  /** "audio" | "loopback" | "broadcast" | "sms" */
  readonly name: string;
  /** FRAME_MAX for this link. */
  readonly mtu: number;
  /** Must be called from a user gesture for audio. */
  start(): Promise<void>;
  /** Resolves when the frame has finished playing. Sends from one side never overlap. */
  send(frame: Uint8Array): Promise<void>;
  onFrame(cb: (frame: Uint8Array) => void): () => void;
  /** Channel activity: true while anyone (including this side) is transmitting. */
  onBusyChange(cb: (busy: boolean) => void): () => void;
  stop(): void;
}

/** A small listener set with an unsubscribe function, used by every transport. */
export class Listeners<T> {
  private set = new Set<(v: T) => void>();
  add(cb: (v: T) => void): () => void {
    this.set.add(cb);
    return () => this.set.delete(cb);
  }
  emit(v: T): void {
    for (const cb of [...this.set]) cb(v);
  }
  clear(): void {
    this.set.clear();
  }
}

/**
 * Air time of one frame, modelled on ggwave (SPEC §9 "Contingency: PACK" and the Gate A
 * numbers): a fixed cost per transmission plus a per-byte cost. The defaults approximate
 * AUDIBLE_FAST: about 0.94 s fixed and 60 ms per byte (a 120-byte frame takes about 8 s).
 */
export interface Airtime {
  fixedMs: number;
  perByteMs: number;
}
export const AUDIBLE_FAST_AIRTIME: Airtime = { fixedMs: 940, perByteMs: 60 };

export function airtimeMs(bytes: number, a: Airtime): number {
  return a.fixedMs + bytes * a.perByteMs;
}
