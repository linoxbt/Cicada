// Every timing rule of the link, in one place (SPEC §9 Rules, §11 Scheduling, §12, §13, A5).

export interface LinkTiming {
  /** Gap between consecutive frames of one transmission (A1: the measured 150 ms). */
  frameGapMs: number;
  /** Sender: how long it listens for ACK/NACK after END before sending anything new. */
  ackWindowMs: number;
  /** Sender: quiet time it waits for before starting a transmission, so it does not talk over a reply. */
  senderGuardMs: number;
  /** Sender: blind resend rounds (HELLO + whole message) while the receiver has never answered. */
  maxBlindRounds: number;
  /** Receiver: quiet time before any outgoing frame. */
  idleMs: number;
  /** Receiver: random extra wait after the channel was busy, against collisions. */
  backoffMinMs: number;
  backoffMaxMs: number;
  /** Receiver: no frame for this long on an incomplete message means a lost END or a lost resend. */
  stallMs: number;
  /** Receiver: NACK rounds per message before it completes with gaps. */
  maxNackRounds: number;
  /** Receiver: NACKs in a row with no answer at all before it decides the sender is gone. */
  maxUnansweredNacks: number;
  /** Sender: END repeats after a window with no ACK/NACK (a lost NACK, ACK or whole short message). */
  maxEndProbes: number;
  /** Receiver: ACTION and RPC_CALL retries, and the wait between them. */
  returnRetries: number;
  returnRetryMs: number;
  /** Receiver: a tool call fails after this long. */
  rpcTimeoutMs: number;
  /**
   * A18: one reply slot. When several phones answer the same HELLO or END, each waits a random
   * whole number of slots (0 to phones - 1) first, and the laptop listens that much longer.
   */
  replySlotMs: number;
  /**
   * Sender: when idle, a HELLO roll call this often, so a phone that starts listening late
   * joins by itself. 0 turns it off (sound: every HELLO costs air time; the console has a
   * "Find phones" button instead).
   */
  beaconMs: number;
}

export const DEFAULT_TIMING: LinkTiming = {
  frameGapMs: 150,
  ackWindowMs: 6000,
  senderGuardMs: 300,
  maxBlindRounds: 3,
  idleMs: 1500,
  backoffMinMs: 300,
  backoffMaxMs: 900,
  stallMs: 8000,
  maxNackRounds: 3,
  maxUnansweredNacks: 5,
  maxEndProbes: 3,
  returnRetries: 3,
  returnRetryMs: 5000,
  rpcTimeoutMs: 45_000,
  replySlotMs: 2500,
  beaconMs: 0,
};

/**
 * A18: links with no air time to save (Wi-Fi, Bluetooth). Frames take microseconds, nothing
 * collides, so the waits shrink to what the network round trip needs.
 */
export const FAST_TIMING: LinkTiming = {
  frameGapMs: 0,
  ackWindowMs: 1500,
  senderGuardMs: 0,
  maxBlindRounds: 3,
  idleMs: 30,
  backoffMinMs: 10,
  backoffMaxMs: 50,
  stallMs: 2500,
  maxNackRounds: 3,
  maxUnansweredNacks: 5,
  maxEndProbes: 3,
  returnRetries: 3,
  returnRetryMs: 1500,
  rpcTimeoutMs: 20_000,
  replySlotMs: 40,
  beaconMs: 3000,
};
