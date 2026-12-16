// Bluetooth on the laptop (A18): a GATT peripheral that phones connect to with Web Bluetooth.
// It joins the Wi-Fi hub as phones do, so the console's "nearby" link carries Wi-Fi and
// Bluetooth phones together and needs no Bluetooth code of its own:
//
//   console ──WebSocket── hub ──┬── Wi-Fi phones
//                               └── this bridge ──BLE── Bluetooth phones
//
// Downlink: each subscribed phone joins the hub; what the hub hands it is cut into 20-byte
// chunks and notified. Uplink: phones write chunks; each phone's stream id keeps them apart,
// and every finished frame goes into the hub.
//
// The radio driver, @stoprocent/bleno, is a native module and is not installed by default:
// CICADA_BLE=1 loads it, and if it is missing the server says how to add it. Whether one
// laptop can serve several phones at once depends on its Bluetooth stack (see docs/PHASES.md).

import { Reassembler, chunkFrame } from "@cicada/transport/ble-chunks";
import { BLE_DOWNLINK, BLE_SERVICE, BLE_UPLINK } from "@cicada/transport/web-bluetooth";
import type { Hub } from "./hub";

export const BLENO_PACKAGE = "@stoprocent/bleno";

/** The parts of bleno this bridge uses, so tests can pass a fake radio. */
export interface BlenoLike {
  readonly state?: string;
  on(event: "stateChange", cb: (state: string) => void): void;
  on(event: "advertisingStart", cb: (err?: Error | null) => void): void;
  on(event: "accept" | "disconnect", cb: (address: string) => void): void;
  startAdvertising(name: string, uuids: string[], cb?: (err?: Error | null) => void): void;
  stopAdvertising(cb?: () => void): void;
  setServices(services: unknown[], cb?: (err?: Error | null) => void): void;
  disconnect?(): void;
  PrimaryService: new (opts: { uuid: string; characteristics: unknown[] }) => unknown;
  Characteristic: (new (opts: CharacteristicOptions) => unknown) & { RESULT_SUCCESS: number; RESULT_UNLIKELY_ERROR: number };
}

export interface CharacteristicOptions {
  uuid: string;
  properties: string[];
  onSubscribe?: (maxValueSize: number, updateValueCallback: (data: Buffer) => void) => void;
  onUnsubscribe?: () => void;
  onWriteRequest?: (data: Buffer, offset: number, withoutResponse: boolean, callback: (result: number) => void) => void;
}

export type BluetoothState = "on" | "off" | "unavailable";

export interface Bluetooth {
  state(): BluetoothState;
  /** Phones subscribed to the downlink right now. */
  connected(): number;
  /** Why Bluetooth is unavailable, for the server log and the console. */
  reason(): string | null;
  stop(): void;
}

export interface BluetoothOptions {
  hub: Hub;
  /** The name phones see in the picker. */
  name?: string;
  bleno?: BlenoLike;
  log?: (line: string) => void;
}

const bare = (uuid: string) => uuid.replace(/-/g, "").toLowerCase();

async function loadBleno(): Promise<BlenoLike> {
  const name = BLENO_PACKAGE; // a variable: neither tsc nor a bundler should go looking for it
  const mod = (await import(name)) as { default?: BlenoLike } & BlenoLike;
  return mod.default ?? mod;
}

export async function startBluetooth(opts: BluetoothOptions): Promise<Bluetooth> {
  const log = opts.log ?? (() => {});
  let bleno: BlenoLike;
  try {
    bleno = opts.bleno ?? (await loadBleno());
  } catch (err) {
    const reason = `Bluetooth needs ${BLENO_PACKAGE}: run \`pnpm --filter @cicada/server add ${BLENO_PACKAGE}\` (it builds a native module), then restart. (${err instanceof Error ? err.message.split("\n")[0] : String(err)})`;
    log(reason);
    return { state: () => "unavailable", connected: () => 0, reason: () => reason, stop: () => {} };
  }
  return bridge(bleno, opts, log);
}

function bridge(bleno: BlenoLike, opts: BluetoothOptions, log: (l: string) => void): Bluetooth {
  const name = opts.name ?? "Cicada";
  const C = bleno.Characteristic;
  const reassembler = new Reassembler(256);
  const uplinkStream = opts.hub.attach("phone", () => {}); // only sends: phones' frames into the hub
  let state: BluetoothState = bleno.state === "poweredOn" ? "on" : "off";
  let reason: string | null = null;
  let downCounter = 0;
  // One hub attachment feeds every subscriber while anyone is subscribed (audit A6). bleno does
  // not say which phone unsubscribed, so the old per-phone handles closed the latest phone's,
  // cutting off a phone that was still there. Now nobody is cut off on a guess: a callback is
  // dropped when it throws (its phone is gone), and all of them when the last phone leaves.
  // Phones tell frames apart by address, as on every link.
  let subscribed = 0;
  const updates = new Set<(data: Buffer) => void>();
  let down: { close(): void } | null = null;

  const downlink = new C({
    uuid: bare(BLE_DOWNLINK),
    properties: ["notify"],
    onSubscribe: (_max, cb) => {
      updates.add(cb);
      subscribed++;
      down ??= opts.hub.attach("phone", (frame) => {
        const { chunks, counter } = chunkFrame(frame, 1, downCounter);
        downCounter = counter;
        for (const update of [...updates]) {
          try {
            for (const c of chunks) update(Buffer.from(c));
          } catch {
            updates.delete(update); // that phone went away
          }
        }
      });
      log(`bluetooth: a phone subscribed (${subscribed} now)`);
    },
    onUnsubscribe: () => {
      subscribed = Math.max(0, subscribed - 1);
      if (subscribed === 0) {
        down?.close();
        down = null;
        updates.clear();
      }
      log(`bluetooth: a phone unsubscribed (${subscribed} now)`);
    },
  });

  const uplink = new C({
    uuid: bare(BLE_UPLINK),
    properties: ["write", "writeWithoutResponse"],
    onWriteRequest: (data, offset, _withoutResponse, callback) => {
      if (offset !== 0) {
        callback(C.RESULT_UNLIKELY_ERROR);
        return;
      }
      const frame = reassembler.push(new Uint8Array(data));
      if (frame) uplinkStream.send(frame);
      callback(C.RESULT_SUCCESS);
    },
  });

  bleno.on("stateChange", (s) => {
    if (s === "poweredOn") {
      state = "on";
      reason = null;
      bleno.startAdvertising(name, [bare(BLE_SERVICE)]);
    } else {
      state = s === "unsupported" || s === "unauthorized" ? "unavailable" : "off";
      reason = state === "unavailable" ? `Bluetooth adapter ${s}` : "Bluetooth is off";
      bleno.stopAdvertising();
    }
    log(`bluetooth: ${s}`);
  });
  bleno.on("advertisingStart", (err) => {
    if (err) {
      reason = `advertising failed: ${err.message}`;
      log(`bluetooth: ${reason}`);
      return;
    }
    bleno.setServices([new bleno.PrimaryService({ uuid: bare(BLE_SERVICE), characteristics: [downlink, uplink] })]);
    log(`bluetooth: advertising as "${name}"`);
  });
  bleno.on("accept", (address) => log(`bluetooth: ${address} connected`));
  bleno.on("disconnect", (address) => log(`bluetooth: ${address} disconnected`));
  if (state === "on") bleno.startAdvertising(name, [bare(BLE_SERVICE)]);

  return {
    state: () => state,
    connected: () => subscribed,
    reason: () => reason,
    stop: () => {
      down?.close();
      down = null;
      updates.clear();
      subscribed = 0;
      uplinkStream.close();
      bleno.stopAdvertising();
      bleno.disconnect?.();
    },
  };
}
