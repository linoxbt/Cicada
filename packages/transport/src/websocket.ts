// Wi-Fi (A18): frames carried by a WebSocket to the laptop's hub (apps/server/src/hub.ts),
// which passes the laptop's frames to every phone and every phone's frames to the laptop.
// One binary message is one frame. The network is fast and ordered, so the channel is never
// busy and send() resolves as soon as the frame is handed to the socket.
//
// The link above already survives loss, so a frame sent while the socket is down is dropped,
// as a frame said while nobody listens would be, and the socket reconnects by itself.

import { type Clock, realClock } from "./clock";
import { Impairer, type Impairment, NO_IMPAIRMENT } from "./impair";
import { Listeners, type Transport } from "./transport";

export type SocketState = "connecting" | "open" | "closed";

/** The parts of the WebSocket API this transport uses, so tests can pass a fake. */
export interface SocketLike {
  binaryType: string;
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  send(data: Uint8Array): void;
  close(): void;
}

export interface WebSocketOptions {
  /** ws:// or wss:// address of the hub, with ?role=laptop or ?role=phone. */
  url: string;
  mtu?: number;
  clock?: Clock;
  impairment?: Impairment;
  random?: () => number;
  /** How long start() waits for the first connection. */
  connectTimeoutMs?: number;
  /** Reconnect waits: doubling from the first to the last. */
  retryMinMs?: number;
  retryMaxMs?: number;
  socket?: (url: string) => SocketLike;
}

const OPEN = 1;

export class WebSocketTransport implements Transport {
  readonly name = "wifi";
  readonly mtu: number;
  readonly impairer: Impairer;
  private readonly frames = new Listeners<Uint8Array>();
  private readonly busy = new Listeners<boolean>();
  private readonly states = new Listeners<SocketState>();
  private ws: SocketLike | null = null;
  private stopped = true;
  private starting: Promise<void> | null = null;
  private cancelStart: (() => void) | null = null;
  private retryMs: number;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private current: SocketState = "closed";
  /** Frames dropped because the socket was down. */
  dropped = 0;

  constructor(private readonly opts: WebSocketOptions) {
    this.mtu = opts.mtu ?? 140;
    this.retryMs = opts.retryMinMs ?? 500;
    this.impairer = new Impairer(opts.clock ?? realClock, { ...(opts.impairment ?? NO_IMPAIRMENT) }, opts.random ?? Math.random);
  }

  get state(): SocketState {
    return this.current;
  }

  /** Resolves on the first connection; rejects if the hub does not answer in time. */
  start(): Promise<void> {
    // A second start() while the first is still connecting waits for the same answer (audit A6).
    if (!this.stopped) return this.starting ?? Promise.resolve();
    this.stopped = false;
    this.starting = new Promise<void>((resolve, reject) => {
      const timeoutMs = this.opts.connectTimeoutMs ?? 8000;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        off();
        this.stop();
        reject(new Error(`no answer from the Wi-Fi hub at ${hostOf(this.opts.url)} after ${timeoutMs / 1000} s`));
      }, timeoutMs);
      const off = this.states.add((s) => {
        if (s !== "open" || settled) return;
        settled = true;
        clearTimeout(timer);
        off();
        resolve();
      });
      // stop() during the wait ends it at once instead of after the timeout.
      this.cancelStart = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        off();
        reject(new Error("the Wi-Fi link was stopped while connecting"));
      };
      this.connect();
    });
    const p = this.starting;
    void p.then(
      () => this.starting === p && (this.starting = null),
      () => this.starting === p && (this.starting = null),
    );
    return p;
  }

  private setState(s: SocketState): void {
    if (s === this.current) return;
    this.current = s;
    this.states.emit(s);
  }

  private connect(): void {
    if (this.stopped) return;
    this.setState("connecting");
    let ws: SocketLike;
    try {
      ws = this.opts.socket ? this.opts.socket(this.opts.url) : (new WebSocket(this.opts.url) as unknown as SocketLike);
    } catch {
      this.retry();
      return;
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.retryMs = this.opts.retryMinMs ?? 500;
      this.setState("open");
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      const bytes = toBytes(ev.data);
      if (!bytes || bytes.length === 0 || bytes.length > this.mtu + 16) return;
      this.impairer.apply(bytes, (f) => this.frames.emit(f));
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.retry();
    };
  }

  private retry(): void {
    if (this.stopped) return;
    this.setState("closed");
    const wait = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, this.opts.retryMaxMs ?? 5000);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, wait);
  }

  send(frame: Uint8Array): Promise<void> {
    if (frame.length > this.mtu) return Promise.reject(new Error(`frame of ${frame.length} bytes exceeds mtu ${this.mtu}`));
    const ws = this.ws;
    if (!ws || ws.readyState !== OPEN) {
      this.dropped++;
      return Promise.resolve();
    }
    ws.send(frame.slice());
    return Promise.resolve();
  }

  onFrame(cb: (frame: Uint8Array) => void): () => void {
    return this.frames.add(cb);
  }

  /** Never busy: the network carries every frame at once and nothing collides. */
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
    const cancel = this.cancelStart;
    this.cancelStart = null;
    cancel?.();
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close();
    } catch {
      /* already closed */
    }
    this.setState("closed");
  }
}

function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
  return null;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * The hub address for a page: the same host as the page (the console, or the phone page the
 * laptop serves), wss:// for an https page.
 */
export function hubUrl(pageUrl: string, role: "laptop" | "phone", room?: string): string {
  const u = new URL(pageUrl);
  // The join key the console put in the phone's link travels on to the hub (see apps/server/src/hub.ts).
  const key = u.searchParams.get("key");
  const q = new URLSearchParams({ role, ...(room ? { room } : {}), ...(key ? { key } : {}) });
  return `${u.protocol === "https:" ? "wss:" : "ws:"}//${u.host}/api/link?${q}`;
}
