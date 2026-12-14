// The status bar (SPEC §12, "Status the receiver must show"). A pure function of the phone's
// state and the time, so every rule is unit-tested and the UI only re-evaluates it.

export type StatusTone = "idle" | "live" | "wait" | "done" | "warn";

export interface Status {
  text: string;
  tone: StatusTone;
}

/** How long "Received …", "New session" and "… could not be received" stay up. */
export const FLASH_MS = 3000;

/** How long "Hearing the laptop" stays up after the last frame the phone had to ignore. */
export const UNSYNCED_MS = 6000;

export interface StatusInput {
  now: number;
  /** A message is arriving: statements so far and the count once END has arrived. */
  receiving: { received: number; count: number | null } | null;
  /** The last NACK asked for these statements and they have not all arrived yet. */
  waitingFor: number | null;
  /** This side is transmitting a burst of this many bytes. */
  sending: number | null;
  /** The last completed message. */
  completed: { at: number; bytes: number; ms: number; missing: number } | null;
  /** When the sender started a new session (a reset), if it replaced another one. */
  newSessionAt: number | null;
  /**
   * When the phone last heard a laptop frame it had to ignore: it has not heard the laptop's
   * HELLO for this session yet, so it cannot use what it hears until the next one.
   */
  unsyncedAt: number | null;
  /** A18: Wi-Fi or Bluetooth, and whether its connection is up. Null over sound. */
  link?: { via: string; state: "connecting" | "open" | "closed" } | null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function statusOf(s: StatusInput): Status {
  if (s.link && s.link.state !== "open") return { text: s.link.state === "connecting" ? `Connecting ${s.link.via}…` : `Lost the laptop, reconnecting ${s.link.via}…`, tone: "wait" };
  if (s.sending !== null) return { text: `Sending ${plural(s.sending, "byte", "bytes")}`, tone: "live" };
  if (s.waitingFor !== null && s.waitingFor > 0) return { text: `Waiting for ${plural(s.waitingFor, "card", "cards")}`, tone: "wait" };
  if (s.receiving) {
    const { received, count } = s.receiving;
    return { text: count === null ? `Receiving ${received}` : `Receiving ${received} of ${count}`, tone: "live" };
  }
  if (s.unsyncedAt !== null && s.now - s.unsyncedAt < UNSYNCED_MS) return { text: "Hearing the laptop, waiting for its start signal", tone: "wait" };
  const recent = (at: number | null) => at !== null && s.now - at < FLASH_MS;
  // The newer of the two flashes wins.
  const c = s.completed;
  if (c && recent(c.at) && !(s.newSessionAt !== null && s.newSessionAt > c.at && recent(s.newSessionAt))) {
    if (c.missing > 0) return { text: `${plural(c.missing, "card", "cards")} could not be received`, tone: "warn" };
    return { text: `Received ${c.bytes} bytes in ${Math.max(1, Math.round(c.ms / 1000))} s`, tone: "done" };
  }
  if (recent(s.newSessionAt)) return { text: "New session", tone: "done" };
  if (s.link) return { text: `Connected ${s.link.via}`, tone: "idle" };
  return { text: "Listening", tone: "idle" };
}

/**
 * Restarts the flashes that a burst of sending covered up, so each is seen for its full time.
 * Over sound the phone's HELLO_ACK and ACK play for longer than FLASH_MS straight after a message
 * completes; without this, "Received …" would never show.
 */
export function resumeFlashes(s: Omit<StatusInput, "now">, sendStartedAt: number, now: number): Pick<StatusInput, "completed" | "newSessionAt"> {
  // A flash was covered if it still had time left when the burst began, or began during it.
  const covered = (at: number | null) => at !== null && at + FLASH_MS > sendStartedAt;
  return {
    completed: s.completed && covered(s.completed.at) ? { ...s.completed, at: now } : s.completed,
    newSessionAt: covered(s.newSessionAt) ? now : s.newSessionAt,
  };
}
