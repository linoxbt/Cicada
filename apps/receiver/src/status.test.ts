import { describe, expect, it } from "vitest";
import { FLASH_MS, resumeFlashes, type StatusInput, statusOf, UNSYNCED_MS } from "./status";

const idle: StatusInput = { now: 100_000, receiving: null, waitingFor: null, sending: null, completed: null, newSessionAt: null, unsyncedAt: null };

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

  it("restarts a flash that sending covered, so it shows after the reply plays", () => {
    const completed = { at: idle.now, bytes: 143, ms: 21_000, missing: 0 };
    // The ACK starts playing as the message completes and lasts 4 s, longer than the flash.
    const end = idle.now + 4000;
    const resumed = resumeFlashes({ ...idle, completed }, idle.now, end);
    expect(resumed.completed?.at).toBe(end);
    expect(statusOf({ ...idle, ...resumed, now: end + 100 }).text).toBe("Received 143 bytes in 21 s");
    expect(statusOf({ ...idle, ...resumed, now: end + FLASH_MS }).text).toBe("Listening");
  });

  it("does not bring back a flash that had already ended before the burst", () => {
    const completed = { at: idle.now - FLASH_MS - 1, bytes: 10, ms: 2000, missing: 0 };
    const resumed = resumeFlashes({ ...idle, completed, newSessionAt: idle.now - FLASH_MS - 1 }, idle.now, idle.now + 2000);
    expect(resumed.completed).toBe(completed);
    expect(resumed.newSessionAt).toBe(idle.now - FLASH_MS - 1);
  });

  it("says it hears the laptop when it has to ignore frames, and forgets that after a while", () => {
    expect(statusOf({ ...idle, unsyncedAt: idle.now - 1000 })).toEqual({ text: "Hearing the laptop, waiting for its start signal", tone: "wait" });
    expect(statusOf({ ...idle, unsyncedAt: idle.now - UNSYNCED_MS }).text).toBe("Listening");
  });

  it("an arriving message wins over the unsynced notice", () => {
    expect(statusOf({ ...idle, unsyncedAt: idle.now, receiving: { received: 2, count: null } }).text).toBe("Receiving 2");
  });

  it("A18: names the nearby link, and says when it is down", () => {
    expect(statusOf({ ...idle, link: { via: "over Wi-Fi", state: "open" } })).toEqual({ text: "Connected over Wi-Fi", tone: "idle" });
    expect(statusOf({ ...idle, link: { via: "by Bluetooth", state: "connecting" } })).toEqual({ text: "Connecting by Bluetooth…", tone: "wait" });
    expect(statusOf({ ...idle, link: { via: "over Wi-Fi", state: "closed" } }).text).toBe("Lost the laptop, reconnecting over Wi-Fi…");
    // A message arriving over a live link shows as it does over sound.
    expect(statusOf({ ...idle, link: { via: "over Wi-Fi", state: "open" }, receiving: { received: 3, count: 14 } }).text).toBe("Receiving 3 of 14");
  });
});
