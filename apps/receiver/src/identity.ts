// A18: this phone's address and nonce, kept apart from the saved screen. The screen is thrown
// away when the build changes; the phone's identity is not, so the laptop keeps knowing it.

import { type Hash4, MAX_ADDRESS, MIN_ADDRESS, hash4FromHex, hash4Hex, randomAddress, randomNonce } from "@cicada/protocol";

export const IDENTITY_KEY = "cicada.phone.id";

export interface PhoneIdentity {
  address: number;
  nonce: Hash4;
}

type KeyValue = Pick<Storage, "getItem" | "setItem">;

/** The saved identity, or a new random one (saved at once). */
export function loadIdentity(storage: KeyValue | null): PhoneIdentity {
  try {
    const raw = storage?.getItem(IDENTITY_KEY);
    if (raw) {
      const o = JSON.parse(raw) as { address?: unknown; nonce?: unknown };
      if (typeof o.address === "number" && o.address >= MIN_ADDRESS && o.address <= MAX_ADDRESS && typeof o.nonce === "string" && /^[0-9a-f]{8}$/.test(o.nonce)) {
        return { address: o.address, nonce: hash4FromHex(o.nonce) };
      }
    }
  } catch {
    // unreadable: start a new identity
  }
  const id = { address: randomAddress(), nonce: randomNonce() };
  saveIdentity(storage, id);
  return id;
}

export function saveIdentity(storage: KeyValue | null, id: PhoneIdentity): void {
  try {
    storage?.setItem(IDENTITY_KEY, JSON.stringify({ address: id.address, nonce: hash4Hex(id.nonce) }));
  } catch {
    // the phone works without it; it just gets a new address next time
  }
}
