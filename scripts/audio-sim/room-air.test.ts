import { describe, expect, it } from "vitest";
import { TYPICAL_DEVICES, splToRms } from "./channel";
import { rms } from "./dsp";
import { roomAir } from "./room-air";
import { SCENARIOS } from "./scenarios";

const quiet = SCENARIOS.find((s) => s.id === "1m-quiet")!;
const tone = (n: number, hz: number, amp: number) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / 48_000));

describe("roomAir", () => {
  const { path, noise } = roomAir({ scenario: quiet, signalRms: 0.06, seed: 3 });
  const laptop = { id: "laptop", sampleRate: 48_000 };
  const phone = { id: "phone", sampleRate: 48_000 };
  const wave = tone(48_000, 4000, 0.06 * Math.SQRT2); // RMS 0.06: the reference level

  it("puts a sounding frame at about the scenario's level at 1 m, and the own microphone far above it", () => {
    const across = path(laptop, phone, wave);
    const own = path(laptop, laptop, wave);
    const level = 20 * Math.log10(rms(across, 4800, 48_000) / splToRms(TYPICAL_DEVICES.signalSplAt1m));
    // Direct sound plus the room's reflections at 1 m: within a few dB of the nominal level.
    expect(level).toBeGreaterThan(-3);
    expect(level).toBeLessThan(9);
    // Closer than 1 m only the direct sound grows; the room's reverberant field is the same everywhere.
    expect(rms(own, 4800, 48_000) / rms(across, 4800, 48_000)).toBeGreaterThan(2);
  });

  it("delivers at the listener's sample rate, with its clock mismatch", () => {
    const phone44 = { id: "phone44", sampleRate: 44_100 };
    const out = path(laptop, phone44, wave);
    const expectedMin = Math.floor(wave.length * (44_100 / 48_000) * (1 - 1e-4));
    expect(out.length).toBeGreaterThanOrEqual(expectedMin);
  });

  it("gives each microphone a continuous noise stream at the room's level", () => {
    const a = noise(phone, 48_000);
    const b = noise(phone, 48_000);
    const db = 20 * Math.log10(rms(a) / splToRms(35));
    expect(Math.abs(db)).toBeLessThan(4); // pink room noise plus mic hiss, after the mic filter
    expect(rms(b) / rms(a)).toBeGreaterThan(0.8);
    expect(rms(b) / rms(a)).toBeLessThan(1.25);
  });
});
