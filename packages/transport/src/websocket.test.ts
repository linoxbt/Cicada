import { describe, expect, it } from "vitest";
import { WebSocketTransport } from "./websocket";

describe("Wi-Fi transport start (audit A6)", () => {
  it("a second start() waits for the same answer instead of claiming success", async () => {
    // Port 9 on loopback: nothing listens, so the hub never answers.
    const t = new WebSocketTransport({ url: "ws://127.0.0.1:9/api/link?role=phone", connectTimeoutMs: 300, retryMinMs: 50 });
    const first = t.start();
    const second = t.start();
    expect(second).toBe(first);
    await expect(second).rejects.toThrow(/no answer from the Wi-Fi hub/);
    expect(t.state).not.toBe("open");
  });

  it("stop() ends a start that is still waiting", async () => {
    const t = new WebSocketTransport({ url: "ws://127.0.0.1:9/api/link?role=phone", connectTimeoutMs: 10_000, retryMinMs: 50 });
    const started = t.start();
    const at = Date.now();
    t.stop();
    await expect(started).rejects.toThrow(/stopped while connecting/);
    expect(Date.now() - at).toBeLessThan(1000);
  });
});
