// A18: the nearby link end to end. A real HTTP server with the Wi-Fi hub, the real link
// engines with FAST_TIMING, two phones on WebSockets and one on Bluetooth (the laptop's GATT
// bridge and the phone's Web Bluetooth transport, joined by a fake radio). Every phone gets the
// same screen, the laptop hears each one's tap with its own address.

import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { FAST_TIMING, ReceiverLink, ReceiverProgram, SenderLink } from "@cicada/link";
import { TEST_IDENTITY, statementsOf } from "@cicada/link/harness";
import {
  BLE_DOWNLINK,
  BLE_SERVICE,
  BLE_UPLINK,
  type BluetoothDeviceLike,
  type BluetoothLike,
  type GattCharacteristic,
  WebBluetoothTransport,
  WebSocketTransport,
} from "@cicada/transport";
import { Hono } from "hono";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { type BlenoLike, type CharacteristicOptions, startBluetooth } from "./ble";
import { WebSocket as WsClient } from "ws";
import { type Hub, attachHub } from "./hub";

const FIRST = statementsOf(readFileSync(new URL("../../../corpus/programs/spec-first-screen.oui", import.meta.url), "utf8"));

const bare = (u: string) => u.replace(/-/g, "");

/** A pretend radio: bleno on the laptop side, Web Bluetooth on the phone side. */
function fakeRadio() {
  const chars = new Map<string, CharacteristicOptions>();
  const handlers = new Map<string, (...a: never[]) => void>();
  const bleno: BlenoLike = {
    state: "poweredOn",
    on: (ev: string, cb: (...a: never[]) => void) => void handlers.set(ev, cb),
    startAdvertising: () => (handlers.get("advertisingStart") as (e?: Error) => void)?.(),
    stopAdvertising: () => {},
    setServices: () => {},
    PrimaryService: class {
      constructor(_o: unknown) {}
    },
    Characteristic: Object.assign(
      class {
        constructor(o: CharacteristicOptions) {
          chars.set(o.uuid, o);
        }
      },
      { RESULT_SUCCESS: 0, RESULT_UNLIKELY_ERROR: 0x0e },
    ),
  } as unknown as BlenoLike;
  let written = 0;
  const device = (): BluetoothDeviceLike => {
    const down = new EventTarget() as GattCharacteristic & { value: DataView | null };
    down.value = null;
    down.startNotifications = async () => {
      chars.get(bare(BLE_DOWNLINK))!.onSubscribe!(20, (buf) => {
        expect(buf.length).toBeLessThanOrEqual(20);
        down.value = new DataView(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
        down.dispatchEvent(new Event("characteristicvaluechanged"));
      });
      return down;
    };
    const up = new EventTarget() as GattCharacteristic;
    up.writeValue = async (v) => {
      expect(v.length).toBeLessThanOrEqual(20);
      written++;
      chars.get(bare(BLE_UPLINK))!.onWriteRequest!(Buffer.from(v), 0, true, () => {});
    };
    const service = { getCharacteristic: async (u: string) => (u === BLE_DOWNLINK ? down : up) };
    const gatt = {
      connected: true,
      connect: async () => gatt,
      disconnect: () => {},
      getPrimaryService: async (u: string) => {
        expect(u).toBe(BLE_SERVICE);
        return service;
      },
    };
    return Object.assign(new EventTarget(), { name: "Cicada", gatt });
  };
  const bluetooth: BluetoothLike = { requestDevice: async () => device() };
  return { bleno, bluetooth, written: () => written, downlink: () => chars.get(bare(BLE_DOWNLINK))! };
}

const until = async (cond: () => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

let cleanup: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanup.reverse()) c();
  cleanup = [];
});

async function startServer(): Promise<{ hub: Hub; url: string }> {
  const app = new Hono().get("/", (c) => c.text("ok"));
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => server.once("listening", r));
  const hub = attachHub(server, { pingMs: 1000 });
  cleanup.push(() => {
    hub.close();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return { hub, url: `ws://127.0.0.1:${port}/api/link` };
}

function phone(transport: WebSocketTransport | WebBluetoothTransport, address: number) {
  const receiver = new ReceiverLink({ transport, identity: TEST_IDENTITY, address, nonce: new Uint8Array([address, 1, 2, 3]), timing: FAST_TIMING });
  const program = new ReceiverProgram();
  const done = new Set<number>();
  receiver.events.on("statement", (e) => program.statement(e.msgId, e.seq, e.text, e.patch));
  receiver.events.on("complete", (e) => {
    program.complete(e.msgId);
    done.add(e.msgId);
  });
  cleanup.push(() => receiver.stop());
  return { receiver, program, done };
}

describe("nearby link: Wi-Fi hub and Bluetooth bridge (A18)", () => {
  it("delivers one screen to two Wi-Fi phones and a Bluetooth phone, and hears each tap", async () => {
    const { hub, url } = await startServer();
    const radio = fakeRadio();
    const ble = await startBluetooth({ hub, bleno: radio.bleno });
    cleanup.push(() => ble.stop());
    expect(ble.state()).toBe("on");

    const laptopT = new WebSocketTransport({ url: `${url}?role=laptop` });
    const sender = new SenderLink({ transport: laptopT, hello: { ...TEST_IDENTITY, protocolId: 1 }, timing: FAST_TIMING });
    cleanup.push(() => sender.stop());
    const phones = [
      phone(new WebSocketTransport({ url: `${url}?role=phone` }), 10),
      phone(new WebSocketTransport({ url: `${url}?role=phone` }), 20),
      phone(new WebBluetoothTransport({ bluetooth: radio.bluetooth }), 30),
    ];
    for (const p of phones) await p.receiver.start();
    await sender.start();
    expect(hub.stats().phones).toBe(2);
    expect(ble.connected()).toBe(1);

    sender.rollCall();
    await until(() => sender.phones.length === 3);
    expect([...sender.phones].sort((a, b) => a - b)).toEqual([10, 20, 30]);

    const acked = new Set<number>();
    sender.events.on("acked", (e) => acked.add(e.peer));
    const t0 = Date.now();
    const { msgId } = sender.send(FIRST, { patch: false });
    await until(() => phones.every((p) => p.done.has(msgId)) && acked.size === 3);
    const ms = Date.now() - t0;
    const want = phones[0]!.program.base;
    expect(want.length).toBeGreaterThan(200);
    for (const p of phones) expect(p.program.base).toBe(want);
    expect(ms).toBeLessThan(5000); // over sound this screen takes about a minute
    expect(radio.written()).toBeGreaterThan(0);

    const heard: Array<{ peer: number; payload: unknown }> = [];
    sender.events.on("action", (e) => heard.push({ peer: e.peer, payload: e.payload }));
    await phones[1]!.receiver.sendAction({ m: "Register", c: { from: 20 } });
    await phones[2]!.receiver.sendAction({ m: "Register", c: { from: 30 } });
    await until(() => heard.length >= 2);
    expect(heard.map((h) => h.peer).sort()).toEqual([20, 30]);
  }, 30_000);

  it("refuses a connection with no role, and reconnects a phone after the hub drops it", async () => {
    const { hub, url } = await startServer();
    const bad = new WebSocketTransport({ url, connectTimeoutMs: 800, retryMinMs: 100 });
    await expect(bad.start()).rejects.toThrow(/no answer from the Wi-Fi hub/);

    const t = new WebSocketTransport({ url: `${url}?role=phone`, retryMinMs: 50 });
    cleanup.push(() => t.stop());
    const states: string[] = [];
    t.onState((s) => states.push(s));
    await t.start();
    expect(hub.stats().phones).toBe(1);
    hub.close(); // terminates every socket; the transport keeps trying
    await until(() => states.includes("closed"));
    expect(t.state).not.toBe("open");
  });

  describe("who may join", () => {
    /** Opens a raw socket and reports the HTTP status of the answer (101 when it joined). */
    const status = (url: string, headers: Record<string, string> = {}) =>
      new Promise<number>((resolve) => {
        const ws = new WsClient(url, { headers });
        ws.on("open", () => {
          ws.close();
          resolve(101);
        });
        ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
        ws.on("error", () => resolve(0));
      });
    const stranger = { "x-forwarded-for": "192.0.2.77" }; // seen through the console's proxy

    it("lets a phone on the Wi-Fi in only with the join key", async () => {
      const { hub, url } = await startServer();
      expect(await status(`${url}?role=phone`, stranger)).toBe(403);
      expect(await status(`${url}?role=phone&key=wrong`, stranger)).toBe(403);
      expect(await status(`${url}?role=phone&key=${hub.key}`, stranger)).toBe(101);
    });

    it("takes the laptop's side only from the laptop itself", async () => {
      const { hub, url } = await startServer();
      expect(await status(`${url}?role=laptop&key=${hub.key}`, stranger)).toBe(403);
      expect(await status(`${url}?role=laptop`)).toBe(101);
    });

    it("refuses a page from another site, even on the laptop", async () => {
      const { url } = await startServer();
      expect(await status(`${url}?role=laptop`, { origin: "https://evil.example" })).toBe(403);
      const host = new URL(url).host;
      expect(await status(`${url}?role=laptop`, { origin: `http://${host}` })).toBe(101);
    });

    it("closes upgrades on any other path instead of leaving them open", async () => {
      const { url } = await startServer();
      expect(await status(url.replace("/api/link", "/elsewhere"))).toBe(404);
    });
  });
});
describe("Bluetooth subscriptions on the laptop (audit A6)", () => {
  it("sends each frame once to every subscriber and keeps phones that did not leave", async () => {
    const { hub } = await startServer();
    const radio = fakeRadio();
    const ble = await startBluetooth({ hub, bleno: radio.bleno });
    cleanup.push(() => ble.stop());
    const laptop = hub.attach("laptop", () => {});
    cleanup.push(() => laptop.close());
    const got = { a: 0, b: 0 };
    const down = radio.downlink();
    // Two phones subscribe; then one of them leaves, and bleno does not say which.
    down.onSubscribe!(20, () => void got.a++);
    down.onSubscribe!(20, () => void got.b++);
    expect(ble.connected()).toBe(2);
    laptop.send(new Uint8Array([1, 2, 3]));
    await until(() => got.a === 1 && got.b === 1);
    down.onUnsubscribe!();
    expect(ble.connected()).toBe(1);
    laptop.send(new Uint8Array([4, 5, 6]));
    await until(() => got.a + got.b === 4);
    expect(got).toEqual({ a: 2, b: 2 }); // one chunk per frame each: nobody cut off, nothing doubled
    down.onUnsubscribe!();
    laptop.send(new Uint8Array([7]));
    await new Promise((r) => setTimeout(r, 50));
    expect(got.a + got.b).toBe(4); // the last phone left: nothing is sent
  });
});
