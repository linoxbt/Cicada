import { describe, expect, it } from "vitest";
import { chunkFrame } from "./ble-chunks";
import { BLE_DOWNLINK, type BluetoothDeviceLike, type GattCharacteristic, WebBluetoothTransport } from "./web-bluetooth";

/** One fake laptop: counts connections and picker prompts, and can push notifications. */
function fakeLaptop() {
  let connects = 0;
  let prompts = 0;
  let notify: ((bytes: Uint8Array) => void) | null = null;
  const writes: Uint8Array[] = [];
  const device = Object.assign(new EventTarget(), {
    name: "Cicada",
    gatt: {
      connected: true,
      connect: async () => {
        connects++;
        return device.gatt;
      },
      disconnect: () => {},
      getPrimaryService: async () => ({
        getCharacteristic: async (u: string) => {
          const c = new EventTarget() as GattCharacteristic & { value: DataView | null };
          if (u === BLE_DOWNLINK) {
            c.startNotifications = async () => {
              notify = (b) => {
                c.value = new DataView(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
                c.dispatchEvent(new Event("characteristicvaluechanged"));
              };
              return c;
            };
          } else {
            c.writeValueWithoutResponse = async (v) => void writes.push(v.slice());
            c.writeValue = c.writeValueWithoutResponse;
          }
          return c;
        },
      }),
    },
  }) as BluetoothDeviceLike;
  return {
    bluetooth: {
      requestDevice: async () => {
        prompts++;
        return device;
      },
    },
    drop: () => device.dispatchEvent(new Event("gattserverdisconnected")),
    push: (frame: Uint8Array) => {
      for (const c of chunkFrame(frame, 1, 0).chunks) notify!(c);
    },
    connects: () => connects,
    prompts: () => prompts,
    writes,
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Web Bluetooth transport (A18)", () => {
  it("receives a chunked frame, writes its own in 20-byte chunks, and reconnects without the picker", async () => {
    const laptop = fakeLaptop();
    const t = new WebBluetoothTransport({ bluetooth: laptop.bluetooth, retryMinMs: 20 });
    const got: Uint8Array[] = [];
    t.onFrame((f) => got.push(f));
    await t.start();
    expect(t.state).toBe("open");
    expect(t.deviceName).toBe("Cicada");

    const frame = new Uint8Array(57).map((_, i) => i * 3);
    laptop.push(frame);
    expect(got).toEqual([frame]);

    await t.send(new Uint8Array(45).fill(7));
    await wait(10);
    expect(laptop.writes.length).toBe(3);
    expect(laptop.writes.every((w) => w.length <= 20)).toBe(true);

    laptop.drop();
    expect(t.state).toBe("closed");
    await t.send(new Uint8Array(5)); // dropped while down, as a frame said to nobody
    expect(t.dropped).toBe(1);
    await wait(80);
    expect(t.state).toBe("open");
    expect(laptop.connects()).toBe(2);
    expect(laptop.prompts()).toBe(1);
    t.stop();
  });

  it("explains a browser without Web Bluetooth", async () => {
    const t = new WebBluetoothTransport({});
    await expect(t.start()).rejects.toThrow(/no Web Bluetooth/);
  });

  it("one reconnect at a time: a drop during a reconnect does not start a second (audit A6)", async () => {
    const laptop = fakeLaptop();
    const t = new WebBluetoothTransport({ bluetooth: laptop.bluetooth, retryMinMs: 20 });
    const got: Uint8Array[] = [];
    t.onFrame((f) => got.push(f));
    await t.start();
    laptop.drop();
    laptop.drop(); // a second event for the same loss
    await wait(120);
    expect(t.state).toBe("open");
    expect(laptop.connects()).toBe(2); // one reconnect, not two
    laptop.push(new Uint8Array([9, 8, 7]));
    expect(got).toEqual([new Uint8Array([9, 8, 7])]); // and one listener: the frame arrives once
    t.stop();
  });

  it("a failed first connect leaves nothing running (audit A6)", async () => {
    const laptop = fakeLaptop();
    const bluetooth = {
      requestDevice: async () => {
        const d = await laptop.bluetooth.requestDevice();
        d.gatt!.connect = async () => {
          throw new Error("out of range");
        };
        return d;
      },
    };
    const t = new WebBluetoothTransport({ bluetooth, retryMinMs: 10 });
    await expect(t.start()).rejects.toThrow(/out of range/);
    expect(t.state).toBe("closed");
    laptop.drop();
    await wait(60);
    expect(t.state).toBe("closed"); // no retry loop behind a failed start
  });
});
