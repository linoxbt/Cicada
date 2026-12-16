// In-memory demo data (SPEC §14 "Seed data"). All of it is fictional; the receiver labels it
// "Demo data". One store per server process; /api/reset (Phase 3) calls reset().

import { NEEDS, type Clinic, type Need } from "@cicada/library/tools";

interface Place {
  name: string;
  serves: readonly Need[];
  km: number;
  open: boolean;
}

export const PLACES: readonly Place[] = [
  { name: "Riverside Health Post", serves: ["med"], km: 1.2, open: true },
  { name: "St. Anne Clinic", serves: ["med"], km: 2.8, open: true },
  { name: "Market Road Aid Point", serves: ["food", "water"], km: 0.9, open: true },
  { name: "Old School Shelter", serves: ["shelter"], km: 1.6, open: true },
  { name: "Ferry Junction Water Tank", serves: ["water"], km: 2.1, open: false },
];

export const STOCK: readonly { item: string; qty: number }[] = [
  { item: "Rice bags", qty: 140 },
  { item: "Water sachets", qty: 2_300 },
  { item: "Mosquito nets", qty: 85 },
  { item: "Tarpaulins", qty: 40 },
  { item: "Ration packs", qty: 210 },
];

/** The counter starts here so the demo's first registration is H-0042. */
export const FIRST_COUNTER = 41;
export const MAX_NEAREST = 3;

export interface Registration {
  id: string;
  name: string;
  phone?: string;
  size: "1" | "3" | "5";
  need: Need;
  packs: number;
  at: Date;
}

/** Ration packs by household size: 5+ people get 3, 2–4 get 2, 1 gets 1 (SPEC §14). */
export function packsFor(size: Registration["size"]): number {
  return size === "5" ? 3 : size === "3" ? 2 : 1;
}

/**
 * The calendar day of `d` in `timeZone` (or the server's own zone). On Vercel the server runs in
 * UTC, so without CICADA_TZ "today" would end at UTC midnight, not the venue's (audit A11).
 */
export function dayKey(d: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export class DemoStore {
  private counter = FIRST_COUNTER;
  private readonly registrations: Registration[] = [];

  /** `now` is injectable so tests control "today"; `timeZone` defaults to CICADA_TZ, then the server's zone. */
  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly timeZone: string | undefined = process.env.CICADA_TZ || undefined,
  ) {
    if (this.timeZone) dayKey(new Date(), this.timeZone); // throws RangeError on an unknown zone, at start
  }

  nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}-${String(this.counter).padStart(4, "0")}`;
  }

  register(input: Omit<Registration, "id" | "packs" | "at">): Registration {
    const r: Registration = { ...input, id: this.nextId("H"), packs: packsFor(input.size), at: this.now() };
    this.registrations.push(r);
    return r;
  }

  /** Open places that serve `need` (any need when omitted), closest first, at most 3. */
  nearest(need?: Need): Clinic[] {
    return PLACES.filter((p) => p.open && (need === undefined || p.serves.includes(need)))
      .sort((a, b) => a.km - b.km)
      .slice(0, MAX_NEAREST)
      .map(({ name, km, open }) => ({ name, km, open }));
  }

  /** Today's registrations counted by urgent need, every need listed (zero included) in a fixed order. */
  summarize(): { need: Need; count: number }[] {
    const today = this.now();
    const key = dayKey(today, this.timeZone);
    const todays = this.registrations.filter((r) => dayKey(r.at, this.timeZone) === key);
    return NEEDS.map((need) => ({ need, count: todays.filter((r) => r.need === need).length }));
  }

  get all(): readonly Registration[] {
    return this.registrations;
  }

  reset(): void {
    this.counter = FIRST_COUNTER;
    this.registrations.length = 0;
  }
}
