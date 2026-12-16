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

describe("Phone refuses a laptop on another build", () => {
  it("shows a blocking notice, and clears it when a matching laptop starts a session", async () => {
    const { BroadcastChannelTransport } = await import("@cicada/transport");
    const { DICT_ID, DICT_SHA256, encodeFrame, encodeHello, FrameType, Codec, hash4FromHex } = await import("@cicada/protocol");
    const { sha256 } = await libraryHash(library.toJSONSchema());
    const p = make(new Memory());
    await p.start();
    const laptop = new BroadcastChannelTransport({ mtu: DEFAULT_AUDIO_CONFIG.frameMax });
    await laptop.start();
    const hello = (session: number, lib: string) =>
      encodeFrame({
        ver: 2, dir: 0, type: FrameType.HELLO, session, msgId: 0, seq: 0, frag: 0, last: true, codec: Codec.RAW, patch: false, peer: 0,
        payload: encodeHello({ libHash: hash4FromHex(lib), dictId: DICT_ID, dictHash: hash4FromHex(DICT_SHA256), protocolId: 1, frameMax: DEFAULT_AUDIO_CONFIG.frameMax, phones: 1 }),
      });
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
    };
    try {
      await laptop.send(hello(9, "deadbeef"));
      await until(() => p.snapshot().mismatch !== null);
      expect(p.snapshot().mismatch).toMatch(/different Cicada build.*component library/);
      expect(p.snapshot().session).toBeNull();
      await laptop.send(hello(10, sha256));
      await until(() => p.snapshot().mismatch === null);
      expect(p.snapshot().mismatch).toBeNull();
    } finally {
      laptop.stop();
    }
  });
});
