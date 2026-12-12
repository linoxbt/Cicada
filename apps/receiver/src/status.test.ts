import { describe, expect, it } from "vitest";
import { FLASH_MS, type StatusInput, statusOf } from "./status";

const idle: StatusInput = { now: 100_000, receiving: null, waitingFor: null, sending: null, completed: null, newSessionAt: null };

describe("statusOf", () => {
  it("listens when nothing is happening", () => {
    expect(statusOf(idle)).toEqual({ text: "Listening", tone: "idle" });
  });

  it("counts statements, with the total once END has arrived", () => {
    expect(statusOf({ ...idle, receiving: { received: 4, count: null } }).text).toBe("Receiving 4");
    expect(statusOf({ ...idle, receiving: { received: 4, count: 9 } }).text).toBe("Receiving 4 of 9");
  });

  it("waits for cards after a NACK, singular and plural", () => {
    const r = { received: 8, count: 9 };
    expect(statusOf({ ...idle, receiving: r, waitingFor: 1 })).toEqual({ text: "Waiting for 1 card", tone: "wait" });
    expect(statusOf({ ...idle, receiving: r, waitingFor: 2 }).text).toBe("Waiting for 2 cards");
  });

  it("shows sending above everything else", () => {
    expect(statusOf({ ...idle, receiving: { received: 1, count: null }, waitingFor: 1, sending: 18 }).text).toBe("Sending 18 bytes");
  });

  it("flashes the result for 3 seconds, then listens again", () => {
    const completed = { at: idle.now - 1000, bytes: 143, ms: 21_400, missing: 0 };
    expect(statusOf({ ...idle, completed })).toEqual({ text: "Received 143 bytes in 21 s", tone: "done" });
    expect(statusOf({ ...idle, completed, now: completed.at + FLASH_MS }).text).toBe("Listening");
  });

  it("says how many cards never arrived", () => {
    const completed = { at: idle.now, bytes: 90, ms: 40_000, missing: 1 };
    expect(statusOf({ ...idle, completed })).toEqual({ text: "1 card could not be received", tone: "warn" });
  });

  it("flashes New session, and the newer flash wins", () => {
    expect(statusOf({ ...idle, newSessionAt: idle.now - 10 }).text).toBe("New session");
    const completed = { at: idle.now - 500, bytes: 10, ms: 2000, missing: 0 };
    expect(statusOf({ ...idle, completed, newSessionAt: idle.now - 100 }).text).toBe("New session");
    expect(statusOf({ ...idle, completed, newSessionAt: idle.now - 900 }).text).toBe("Received 10 bytes in 2 s");
  });
});
