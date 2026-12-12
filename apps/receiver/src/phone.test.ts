import { library } from "@cicada/library";
import { libraryHash } from "@cicada/library/hash";
import { DEFAULT_AUDIO_CONFIG } from "@cicada/transport-audio/config";
import { NO_IMPAIRMENT } from "@cicada/transport";
import { afterEach, describe, expect, it } from "vitest";
import { Phone } from "./phone";
import { STORAGE_KEY, load, save } from "./persist";

class Memory {
  map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

const OPTIONS = { transport: "broadcast" as const, audio: DEFAULT_AUDIO_CONFIG, impairment: NO_IMPAIRMENT };
const PROGRAM = 'root=Stack([hdr])\nhdr=CardHeader("Register household","Ward 4")';
const phones: Phone[] = [];
const make = (storage: Memory) => {
  const p = new Phone(OPTIONS, storage);
  phones.push(p);
  return p;
};

afterEach(() => {
  for (const p of phones.splice(0)) p.stop();
});

describe("Phone restores what the last visit saved (SPEC §12)", () => {
  it("shows the saved screen and session at once, before it starts", async () => {
    const m = new Memory();
    const { sha256 } = await libraryHash(library.toJSONSchema());
    save(m, { program: PROGRAM, session: 7, library: sha256, formState: { $nm: "Amina" } });
    const p = make(m);
    expect(p.snapshot().program).toBe(PROGRAM);
    expect(p.snapshot().session).toBe(7);
    expect(p.initialState).toEqual({ $nm: "Amina" });
    await p.start();
    expect(p.snapshot().program).toBe(PROGRAM);
    expect(p.snapshot().session).toBe(7);
  });

  it("saves typed form state with the screen", async () => {
    const m = new Memory();
    const { sha256 } = await libraryHash(library.toJSONSchema());
    save(m, { program: PROGRAM, session: 7, library: sha256, formState: {} });
    const p = make(m);
    await p.start();
    p.stateChanged({ $nm: "Amina Bello" });
    expect(load(m)).toEqual({ program: PROGRAM, session: 7, library: sha256, formState: { $nm: "Amina Bello" } });
  });

  it("drops a screen saved by a different build", async () => {
    const m = new Memory();
    save(m, { program: PROGRAM, session: 7, library: "another-build", formState: {} });
    const p = make(m);
    await p.start();
    expect(p.snapshot().program).toBe("");
    expect(p.snapshot().session).toBeNull();
    expect(m.getItem(STORAGE_KEY)).toBeNull();
  });

  it("starts empty with nothing saved", () => {
    const p = make(new Memory());
    expect(p.snapshot().program).toBe("");
    expect(p.snapshot().session).toBeNull();
  });
});
