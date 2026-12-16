// Bluetooth on the phone (A18): Web Bluetooth to the laptop's GATT service (apps/server/src/
// ble.ts). The laptop's frames arrive as notifications on the downlink characteristic; the
// phone writes its own to the uplink characteristic. Both are cut into 20-byte chunks
// (ble-chunks.ts).
//
// Chrome on Android, desktop Chrome and Edge have Web Bluetooth; Safari on iPhone does not.
// start() must run inside a tap: the browser shows its device picker then. After that, a
// dropped connection is retried on the same device without asking again.

import { type Clock, realClock } from "./clock";
import { BLE_CHUNK_BYTES, Reassembler, chunkFrame, randomStream } from "./ble-chunks";
import { Impairer, type Impairment, NO_IMPAIRMENT } from "./impair";
import { Listeners, type Transport } from "./transport";
import type { SocketState } from "./websocket";

/** Cicada's GATT service and its two characteristics. */
export const BLE_SERVICE = "6c0e0001-5c1a-4c1d-9a0e-c1cada000001";
export const BLE_DOWNLINK = "6c0e0002-5c1a-4c1d-9a0e-c1cada000001";
export const BLE_UPLINK = "6c0e0003-5c1a-4c1d-9a0e-c1cada000001";

// The few Web Bluetooth types this file needs (lib.dom does not declare them).
export interface GattCharacteristic extends EventTarget {
  readonly value?: DataView | null;
  startNotifications(): Promise<GattCharacteristic>;
  writeValueWithoutResponse?(value: Uint8Array): Promise<void>;
  writeValue(value: Uint8Array): Promise<void>;
}
interface GattService {
  getCharacteristic(uuid: string): Promise<GattCharacteristic>;
}
interface GattServer {
  readonly connected: boolean;
  connect(): Promise<GattServer>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<GattService>;
}
export interface BluetoothDeviceLike extends EventTarget {
  readonly name?: string;
  readonly gatt?: GattServer;
}
export interface BluetoothLike {
  requestDevice(options: { filters: { services: string[] }[]; optionalServices?: string[] }): Promise<BluetoothDeviceLike>;
}

export interface WebBluetoothOptions {
  mtu?: number;
  clock?: Clock;
  impairment?: Impairment;
  random?: () => number;
  retryMinMs?: number;
  retryMaxMs?: number;
  /** navigator.bluetooth, or a fake in tests. */
  bluetooth?: BluetoothLike;
}

/** True when this browser has Web Bluetooth (Chrome on Android, desktop Chrome and Edge). */
export function hasWebBluetooth(): boolean {
  return typeof navigator !== "undefined" && "bluetooth" in navigator;
}

export class WebBluetoothTransport implements Transport {
  readonly name = "bluetooth";
  readonly mtu: number;
  readonly impairer: Impairer;
  private readonly frames = new Listeners<Uint8Array>();
  private readonly busy = new Listeners<boolean>();
  private readonly states = new Listeners<SocketState>();
  private reassembler: Reassembler;
  /** The connect in flight, so a drop during it cannot start a second one (audit A6). */
  private connecting: Promise<void> | null = null;
  private down: GattCharacteristic | null = null;
  private readonly stream: number;
  private counter = 0;
  private device: BluetoothDeviceLike | null = null;
  private uplink: GattCharacteristic | null = null;
  private writes: Promise<void> = Promise.resolve();
  private stopped = true;
  private retryMs: number;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private current: SocketState = "closed";
  dropped = 0;

  constructor(private readonly opts: WebBluetoothOptions = {}) {
    this.mtu = opts.mtu ?? 140;
    this.retryMs = opts.retryMinMs ?? 500;
    this.stream = randomStream(opts.random);
    this.reassembler = new Reassembler(this.mtu + 16);
    this.impairer = new Impairer(opts.clock ?? realClock, { ...(opts.impairment ?? NO_IMPAIRMENT) }, opts.random ?? Math.random);
  }

  get state(): SocketState {
    return this.current;
  }

  /** The laptop's name, once picked. */
  get deviceName(): string | null {
    return this.device?.name ?? null;
  }

  private bt(): BluetoothLike {
    const bt = this.opts.bluetooth ?? (typeof navigator !== "undefined" ? (navigator as unknown as { bluetooth?: BluetoothLike }).bluetooth : undefined);
    if (!bt) throw new Error("this browser has no Web Bluetooth: use Chrome on Android, or sound");
    return bt;
  }

  /** Shows the browser's device picker (call it from a tap), then connects. */
  async start(): Promise<void> {
    if (!this.stopped) return this.connecting ?? undefined;
    const device = await this.bt().requestDevice({ filters: [{ services: [BLE_SERVICE] }] });
    this.stopped = false;
    this.device = device;
    device.addEventListener("gattserverdisconnected", this.onDisconnected);
    try {
      await this.connect();
    } catch (err) {
      // A failed first connect leaves nothing running: no listener, no retries (audit A6).
      this.stop();
      throw err;
    }
  }

  private setState(s: SocketState): void {
    if (s === this.current) return;
    this.current = s;
    this.states.emit(s);
  }

  private connect(): Promise<void> {
    this.connecting ??= this.openGatt().finally(() => (this.connecting = null));
    return this.connecting;
  }

  private async openGatt(): Promise<void> {
    const gatt = this.device?.gatt;
    if (!gatt) throw new Error("the picked device has no GATT server");
    const live = () => {
      if (this.stopped) throw new Error("bluetooth stopped while connecting");
    };
    this.setState("connecting");
    const server = await gatt.connect();
    live();
    const service = await server.getPrimaryService(BLE_SERVICE);
    live();
    const down = await service.getCharacteristic(BLE_DOWNLINK);
    const up = await service.getCharacteristic(BLE_UPLINK);
    live();
    // A frame cut by the drop must not be glued to the next connection's chunks, and a
    // characteristic object Chrome hands back again must not get a second listener.
    this.reassembler = new Reassembler(this.mtu + 16);
    this.down?.removeEventListener("characteristicvaluechanged", this.onValue);
    this.down = down;
    down.addEventListener("characteristicvaluechanged", this.onValue);
    await down.startNotifications();
    live();
    this.uplink = up;
    this.retryMs = this.opts.retryMinMs ?? 500;
    this.setState("open");
  }

  private onValue = (ev: Event): void => {
    const v = (ev.target as GattCharacteristic).value;
    if (!v) return;
    const frame = this.reassembler.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    if (frame) this.impairer.apply(frame, (f) => this.frames.emit(f));
  };

  private onDisconnected = (): void => {
    this.uplink = null;
    // A connect in flight fails on its own and comes back here; a retry already waits.
    if (this.stopped || this.connecting || this.retryTimer) return;
    this.setState("closed");
    const wait = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, this.opts.retryMaxMs ?? 5000);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.stopped) return;
      this.connect().catch(() => this.onDisconnected());
    }, wait);
  };

  /**
   * Queues the frame's chunks behind earlier writes (GATT allows one operation at a time) and
   * resolves at once: the link must not stall on the radio.
   */
  send(frame: Uint8Array): Promise<void> {
    if (frame.length > this.mtu) return Promise.reject(new Error(`frame of ${frame.length} bytes exceeds mtu ${this.mtu}`));
    const up = this.uplink;
    if (!up || this.current !== "open") {
      this.dropped++;
      return Promise.resolve();
    }
    const { chunks, counter } = chunkFrame(frame, this.stream, this.counter);
    this.counter = counter;
    this.writes = this.writes.then(async () => {
      try {
        for (const c of chunks) {
          if (c.length > BLE_CHUNK_BYTES) throw new Error("chunk too large");
          await (up.writeValueWithoutResponse ? up.writeValueWithoutResponse(c) : up.writeValue(c));
        }
      } catch {
        this.dropped++;
      }
    });
    return Promise.resolve();
  }

  onFrame(cb: (frame: Uint8Array) => void): () => void {
    return this.frames.add(cb);
  }

  onBusyChange(cb: (busy: boolean) => void): () => void {
    return this.busy.add(cb);
  }

  onState(cb: (s: SocketState) => void): () => void {
    return this.states.add(cb);
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.device?.removeEventListener("gattserverdisconnected", this.onDisconnected);
    this.down?.removeEventListener("characteristicvaluechanged", this.onValue);
    this.down = null;
    try {
      this.device?.gatt?.disconnect();
    } catch {
      /* already gone */
    }
    this.uplink = null;
    this.setState("closed");
  }
}
