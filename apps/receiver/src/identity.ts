// A18: this phone's address and nonce, kept apart from the saved screen. The screen is thrown
// away when the build changes; the phone's identity is not, so the laptop keeps knowing it.

import { type Hash4, MAX_ADDRESS, MIN_ADDRESS, hash4FromHex, hash4Hex, randomAddress, randomNonce } from "@cicada/protocol";

export const IDENTITY_KEY = "cicada.phone.id";

export interface PhoneIdentity {
  address: number;
  nonce: Hash4;
  /**
   * The last msgId and call id this phone sent. Kept with the identity, not the screen: after
   * a reload the laptop still remembers the ids it answered, and a reused id would read as a
   * retry of the old tap.
   */
  counters: { msgId: number; callId: number };
}

const int = (n: unknown, lo: number, hi: number): n is number => typeof n === "number" && Number.isInteger(n) && n >= lo && n <= hi;

/** Counters for a phone with none saved: a random start, so a lost save rarely repeats an id. */
function freshCounters(random: () => number): PhoneIdentity["counters"] {
  return { msgId: 1 + Math.floor(random() * 255), callId: Math.floor(random() * 256) };
}

type KeyValue = Pick<Storage, "getItem" | "setItem">;

/** The saved identity, or a new random one (saved at once). */
export function loadIdentity(storage: KeyValue | null, random: () => number = Math.random): PhoneIdentity {
  try {
    const raw = storage?.getItem(IDENTITY_KEY);
    if (raw) {
      const o = JSON.parse(raw) as { address?: unknown; nonce?: unknown; counters?: { msgId?: unknown; callId?: unknown } };
      if (int(o.address, MIN_ADDRESS, MAX_ADDRESS) && typeof o.nonce === "string" && /^[0-9a-f]{8}$/.test(o.nonce)) {
        const c = o.counters;
        const counters = c && int(c.msgId, 0, 255) && int(c.callId, -1, 255) ? { msgId: c.msgId, callId: c.callId } : freshCounters(random);
        return { address: o.address, nonce: hash4FromHex(o.nonce), counters };
      }
    }
  } catch {
    // unreadable: start a new identity
  }
  const id = { address: randomAddress(), nonce: randomNonce(), counters: freshCounters(random) };
  saveIdentity(storage, id);
  return id;
}

export function saveIdentity(storage: KeyValue | null, id: PhoneIdentity): void {
  try {
    storage?.setItem(IDENTITY_KEY, JSON.stringify({ address: id.address, nonce: hash4Hex(id.nonce), counters: id.counters }));
  } catch {
    // the phone works without it; it just gets a new address next time
  }
}
