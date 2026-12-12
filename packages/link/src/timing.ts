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
};
