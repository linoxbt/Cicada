// The sender console's state (SPEC §15): one object that owns the link, talks to the agent
// server, and publishes an immutable snapshot for React. Every number it shows is measured
// from frames and statements, never typed in.
//
// Transports: "audio" plays frames through the speaker and hears the phone through the
// microphone, with the settings the server reports from .env; "loopback" runs the phone's
// link in this page (the mirror is that phone's display, and its taps and tool calls travel
// back over the simulated air); "broadcast" talks to the receiver app in another tab. With
// audio and broadcast, the mirror shows what was sent.
//
// Many phones (A18): the laptop's prompts go to every phone, in the console's own server
// conversation (the room). A tap or tool call from one phone runs in that phone's own
// conversation, forked from the room, and its answer goes to that phone alone. The console
// keeps what each phone has confirmed; a phone that joins after the first screen gets the
// whole room program addressed to it.

import { measureMessage } from "@cicada/bench";
import { READ_ONLY_TOOLS, TOOL_NAMES, trimToolResult } from "@cicada/library/tools";
import {
  FAST_TIMING,
  type PhoneActionEvent,
  ReceiverLink,
  ReceiverProgram,
  SenderLink,
  type ToolFunction,
  actionPayload,
  applyMessage,
  formStateOf,
  phoneToolProvider,
  travels,
} from "@cicada/link";
import { ALL_PHONES, type Frame, FrameType, frameTypeName, hash4FromHex, minify, splitStatements } from "@cicada/protocol";
import { BroadcastChannelTransport, Impairer, type Impairment, type SocketState, type Transport, WebSocketTransport, createLoopbackPair, hubUrl, realClock } from "@cicada/transport";
import type { AudioTransport } from "@cicada/transport-audio";
import type { AudioConfig } from "@cicada/transport-audio/config";
import { protocolId } from "@cicada/transport-audio/protocols";
import { type WebAudioIO, createWebAudioTransport } from "@cicada/transport-audio/web";
import { TurnPipeline } from "./pipeline";
import { StreamStalledError, readSse } from "./sse";
import { type StatementError, stateDefaults } from "./validate";

/** A18: "nearby" is the laptop's hub, carrying Wi-Fi and Bluetooth phones alike. */
export type TransportKind = "audio" | "loopback" | "broadcast" | "nearby";
export type ChipState = "queued" | "fixing" | "sending" | "sent" | "acked" | "resent" | "dropped";

export interface Chip {
  key: string;
  name: string;
  state: ChipState;
  seq: number | null;
  note?: string;
}

export interface TurnEntry {
  id: number;
  direction: "out" | "in";
  text: string;
  detail: string;
}

export interface FrameEntry {
  id: number;
  at: number;
  direction: "out" | "in";
  side: "laptop" | "phone";
  type: string;
  msgId: number;
  seq: number;
  /** Fragment index, or null for a frame that is not part of a split statement. */
  frag: number | null;
  bytes: number;
  /** A18: the phone it went to (0: every phone) or came from. */
  peer: number;
}

/** A18: a phone in the room, as the roster panel shows it. */
export interface PhoneEntry {
  address: number;
  /** "away": two messages in a row went unanswered; it rejoins when heard again. */
  state: "ok" | "away";
  /** Messages it confirmed. */
  acked: number;
  /** Whether what it confirmed matches the room's program (its own taps aside). */
  current: boolean;
}

export interface Health {
  ok: boolean;
  model: string;
  replay: boolean;
  libraryHash: string;
  dictId: number;
  dictHash: string;
  link: AudioConfig;
  /** A18: absent from older servers. */
  local?: {
    wifi: boolean;
    addresses: string[];
    bluetooth: "on" | "off" | "unavailable" | null;
    connected: { wifi: number; bluetooth: number };
    /** The phones' join key; only a console on the laptop itself is told it. */
    key?: string;
  };
}

/** A18: the nearby link's state, and the address phones open to join it. */
export interface NearbyState {
  socket: SocketState;
  joinUrls: string[];
  bluetooth: "on" | "off" | "unavailable" | null;
  connected: { wifi: number; bluetooth: number };
}

/**
 * The page phones open to join over Wi-Fi: this console's own host, or, when the console is
 * open on localhost, each of the laptop's LAN addresses on the same port.
 */
export function joinUrls(page: { protocol: string; hostname: string; host: string; port: string }, addresses: string[], key?: string): string[] {
  // The hub lets a phone in only with its join key (hub.ts), so the link carries it.
  const path = `/phone/?transport=wifi${key ? `&key=${encodeURIComponent(key)}` : ""}`;
  const local = page.hostname === "localhost" || page.hostname === "127.0.0.1" || page.hostname === "[::1]";
  if (!local) return [`${page.protocol}//${page.host}${path}`];
  return addresses.map((a) => `${page.protocol}//${a}${page.port ? `:${page.port}` : ""}${path}`);
}

export interface MessageStats {
  msgId: number;
  mode: "full" | "patch";
  statements: number;
  rawBytes: number;
  codecBytes: number;
  /** The whole screen after this message as Thesys C1 JSON, raw and deflated (SPEC §10). */
  jsonRaw: number;
  jsonDeflated: number;
  airBytes: number;
  startedAt: number | null;
  doneAt: number | null;
}

export interface Snapshot {
  transport: TransportKind;
  /** Audio: the microphone's state and its band level against the busy threshold (0–1+). */
  audio: { mic: "starting" | "on" | "failed"; level: number; busy: boolean; sampleRate: number | null; device: string | null; processing: string[] } | null;
  impairment: Impairment;
  /** Rehearsal: the statement whose first transmission will be lost, if armed. */
  loseArmed: string | null;
  health: Health | null;
  healthError: string | null;
  busy: boolean;
  synced: boolean;
  blocked: boolean;
  /** A18: the phones heard in this session. */
  phones: PhoneEntry[];
  /** A18: the nearby link (Wi-Fi and Bluetooth through the laptop's hub), when chosen. */
  nearby: NearbyState | null;
  turns: TurnEntry[];
  chips: Chip[];
  frames: FrameEntry[];
  mirror: string;
  mirrorStreaming: boolean;
  message: MessageStats | null;
  phoneBytes: number;
  error: string | null;
  now: number;
}

const FRAME_LOG = 120;

/**
 * Loss on what the laptop plays, for the audio transport's "simulate loss" controls: a lost
 * frame is not played at all. Reorder and duplicate do not apply to sound.
 */
class OutboundLoss implements Transport {
  readonly impairer: Impairer;
  constructor(
    private readonly inner: Transport,
    impairment: Impairment,
  ) {
    this.impairer = new Impairer(realClock, { ...impairment, reorder: 0, duplicate: 0 });
  }
  get name() {
    return this.inner.name;
  }
  get mtu() {
    return this.inner.mtu;
  }
  start() {
    return this.inner.start();
  }
  send(b: Uint8Array): Promise<void> {
    this.impairer.settings = { ...this.impairer.settings, reorder: 0, duplicate: 0 };
    let out: Promise<void> | null = null;
    this.impairer.apply(b, (f) => (out = this.inner.send(f)));
    return out ?? Promise.resolve();
  }
  onFrame(cb: (b: Uint8Array) => void) {
    return this.inner.onFrame(cb);
  }
  onBusyChange(cb: (busy: boolean) => void) {
    return this.inner.onBusyChange(cb);
  }
  stop() {
    this.inner.stop();
  }
}

/**
 * Rehearsal for the demo's dropout moment (DEMO.md, A10) without covering a microphone: while
 * `dark`, nothing the laptop sends reaches the air. The console darkens it for the first
 * transmission of one named statement, so that statement is lost and the NACK brings it back.
 */
class OutboundGate implements Transport {
  dark = false;
  constructor(private readonly inner: Transport) {}
  get name() {
    return this.inner.name;
  }
  get mtu() {
    return this.inner.mtu;
  }
  start() {
    return this.inner.start();
  }
  send(b: Uint8Array): Promise<void> {
    return this.dark ? Promise.resolve() : this.inner.send(b);
  }
  onFrame(cb: (b: Uint8Array) => void) {
    return this.inner.onFrame(cb);
  }
  onBusyChange(cb: (busy: boolean) => void) {
    return this.inner.onBusyChange(cb);
  }
  stop() {
    this.inner.stop();
  }
}

/** A tool result in a few words for the turn log: an id, or a row count. */
function brief(d: unknown): string {
  if (d && typeof d === "object") {
    const o = d as Record<string, unknown>;
    if (typeof o.id === "string") return `→ ${o.id}`;
    if (Array.isArray(o.rows)) return `→ ${o.rows.length} rows`;
  }
  return "→ ok";
}

export class SenderConsole {
  private snap: Snapshot;
  private listeners = new Set<() => void>();
  private scheduled = false;
  private ids = 0;
  private sender: SenderLink | null = null;
  private phone: ReceiverLink | null = null;
  /** The loopback phone's tools: one provider per phone, so its cache lives as long as it does. */
  private loopTools: Record<string, ToolFunction> | null = null;
  private phoneProgram = new ReceiverProgram();
  private sentProgram = new ReceiverProgram();
  private impairer: Impairer | null = null;
  private gate: OutboundGate | null = null;
  private transports: Transport[] = [];
  private audioIo: WebAudioIO | null = null;
  /** Queued statement texts by msgId (by name, then by seq once sent), and who the message is for. */
  private sentTexts = new Map<number, SentRecord>();
  /** A18: what each phone has confirmed, by address: its base program. */
  private phoneBases = new Map<number, { base: string; acked: number; resynced: boolean }>();
  /** Turns run one at a time; taps from several phones wait their turn. */
  private turnChain: Promise<void> = Promise.resolve();
  /** The running turn's request; aborted by Reset and by a change of link. */
  private turnAbort: AbortController | null = null;
  /** Bumped by Reset and a change of link: turns queued before it are dropped. */
  private epoch = 0;
  private healthTimer: ReturnType<typeof setTimeout> | null = null;
  private chipBySeq = new Map<string, string>();
  private nearby: WebSocketTransport | null = null;
  private nearbyTimer: ReturnType<typeof setInterval> | null = null;
  private sessionId = `console-${Math.random().toString(36).slice(2, 10)}`;

  constructor(private readonly api = "") {
    this.snap = {
      transport: "loopback",
      audio: null,
      impairment: { loss: 0, reorder: 0, duplicate: 0 },
      loseArmed: null,
      health: null,
      healthError: null,
      busy: false,
      synced: false,
      blocked: false,
      phones: [],
      nearby: null,
      turns: [],
      chips: [],
      frames: [],
      mirror: "",
      mirrorStreaming: false,
      message: null,
      phoneBytes: 0,
      error: null,
      now: performance.now(),
    };
  }

  // ---------------------------------------------------------------------------------------
  // React glue

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };

  snapshot = (): Snapshot => this.snap;

  private set(patch: Partial<Snapshot>): void {
    this.snap = { ...this.snap, ...patch, now: performance.now() };
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      for (const l of this.listeners) l();
    });
  }

  // ---------------------------------------------------------------------------------------
  // Setup

  async init(): Promise<void> {
    if (this.healthTimer) clearTimeout(this.healthTimer);
    this.healthTimer = null;
    try {
      const res = await fetch(`${this.api}/api/health`);
      if (!res.ok) throw new Error(`it answered ${res.status}`);
      const health = (await res.json()) as Health;
      this.set({ health, healthError: health.ok ? null : "No model configured on the server: set NEBIUS_API_KEY and NEBIUS_MODEL, or start it with DEMO_REPLAY=1" });
    } catch (err) {
      // Started before the server, or the server restarted: keep trying, the page need not be reloaded.
      this.set({ healthError: `Agent server unreachable (trying again): ${err instanceof Error ? err.message : String(err)}` });
      this.healthTimer = setTimeout(() => void this.init(), 3000);
      return;
    }
    await this.connect(this.snap.transport);
  }

  /** Stops the running turn and drops the queued ones. */
  private abortTurns(): void {
    this.epoch++;
    this.turnAbort?.abort();
    this.turnAbort = null;
  }

  async setTransport(kind: TransportKind): Promise<void> {
    if (kind === this.snap.transport && this.sender) return;
    this.set({ transport: kind });
    await this.connect(kind);
  }

  setImpairment(i: Impairment): void {
    this.set({ impairment: i });
    if (this.impairer) this.impairer.settings = { ...i };
  }

  dropNext(n: number): void {
    this.impairer?.dropNext(n);
  }

  /** Rehearsal: lose the first transmission of the next statement with this name (null disarms). */
  loseStatement(name: string | null): void {
    this.set({ loseArmed: name?.trim() || null });
  }

  private async connect(kind: TransportKind): Promise<void> {
    const health = this.snap.health;
    if (!health) return;
    this.abortTurns();
    this.teardown();
    const mtu = health.link.frameMax;
    let senderTransport: Transport;
    if (kind === "audio") {
      // Inside the select's change event: the AudioContext may start.
      const { transport, io } = createWebAudioTransport(health.link);
      const lossy = new OutboundLoss(transport, this.snap.impairment);
      this.impairer = lossy.impairer;
      this.audioIo = io;
      senderTransport = lossy;
      this.transports = [lossy];
      this.set({ audio: { mic: "starting", level: 0, busy: false, sampleRate: null, device: null, processing: [] } });
      this.watchAudio(transport, io);
    } else if (kind === "loopback") {
      const pair = createLoopbackPair({ mtu, impairment: { ...this.snap.impairment } });
      this.impairer = pair.impairer;
      senderTransport = pair.a;
      this.phone = new ReceiverLink({ transport: pair.b, identity: this.identity(health) });
      this.loopTools = phoneToolProvider(this.phone, TOOL_NAMES, { readOnly: READ_ONLY_TOOLS });
      this.wirePhone(this.phone);
      this.transports = [pair.a, pair.b];
    } else if (kind === "nearby") {
      if (!health.local?.wifi) {
        this.set({ error: "The nearby link (Wi-Fi and Bluetooth) needs the laptop to run the server itself: pnpm dev. This hosted console has no hub; use sound." });
        return;
      }
      const t = new WebSocketTransport({ url: hubUrl(location.href, "laptop"), mtu, impairment: { ...this.snap.impairment } });
      this.impairer = t.impairer;
      senderTransport = t;
      this.transports = [t];
      this.nearby = t;
      t.onState((socket) => this.snap.nearby && this.set({ nearby: { ...this.snap.nearby, socket } }));
      this.set({ nearby: this.nearbyState(health, "connecting") });
      this.nearbyTimer = setInterval(() => void this.pollNearby(), 3000);
    } else {
      const t = new BroadcastChannelTransport({ mtu, impairment: { ...this.snap.impairment } });
      this.impairer = t.impairer;
      senderTransport = t;
      this.transports = [t];
    }
    this.gate = new OutboundGate(senderTransport);
    this.sender = new SenderLink({
      // A18: no air time to save; phones that open the page late join at the next roll call.
      ...(kind === "nearby" ? { timing: FAST_TIMING } : {}),
      transport: this.gate,
      hello: { ...this.identity(health), protocolId: protocolId(health.link.protocol) },
    });
    this.wireSender(this.sender);
    if (this.phone) await this.phone.start();
    try {
      await this.sender.start();
    } catch (err) {
      const msg = String(err instanceof Error ? err.message : err);
      const what = kind === "audio" ? "Microphone" : kind === "nearby" ? "Nearby link" : kind === "broadcast" ? "Browser tab link" : "Link";
      // Nothing half-started stays behind: Send says it is not connected instead of hanging.
      this.teardown();
      if (kind === "audio") this.set({ audio: { mic: "failed", level: 0, busy: false, sampleRate: null, device: null, processing: [] } });
      this.set({ error: `${what} failed: ${msg}. Pick the link again to retry.` });
      return;
    }
    if (kind === "audio" && this.audioIo) {
      const io = this.audioIo;
      this.set({ audio: this.snap.audio && { ...this.snap.audio, mic: "on", sampleRate: io.sampleRate, device: io.device?.label ?? null, processing: io.device?.processing ?? [] } });
    }
    this.set({ synced: false, blocked: false, phones: [], chips: [], frames: [], message: null, mirror: "", phoneBytes: 0 });
  }

  private nearbyState(h: Health, socket: SocketState): NearbyState {
    const local = h.local ?? { wifi: false, addresses: [], bluetooth: null, connected: { wifi: 0, bluetooth: 0 } };
    return { socket, joinUrls: joinUrls(location, local.addresses, local.key), bluetooth: local.bluetooth, connected: local.connected };
  }

  /** Phones joining and leaving the hub show up between roll calls. */
  private async pollNearby(): Promise<void> {
    try {
      const h = (await (await fetch(`${this.api}/api/health`)).json()) as Health;
      if (this.nearby && this.snap.nearby) this.set({ nearby: this.nearbyState(h, this.nearby.state) });
    } catch {
      /* the next poll tries again */
    }
  }

  /** A18: a HELLO roll call, so every phone in earshot answers and joins the roster. */
  findPhones(): void {
    this.sender?.rollCall();
  }

  private identity(h: Health) {
    return { libHash: hash4FromHex(h.libraryHash), dictId: h.dictId, dictHash: hash4FromHex(h.dictHash) };
  }

  private watchAudio(transport: AudioTransport, io: WebAudioIO): void {
    let last = 0;
    transport.onLevel((l) => {
      const now = Date.now();
      if (now - last < 100 || this.audioIo !== io) return;
      last = now;
      if (this.snap.audio) this.set({ audio: { ...this.snap.audio, level: l.threshold > 0 ? l.level / l.threshold : 0, busy: l.busy } });
    });
  }

  /** Stops everything this console started: the running turn, the health retry and the link. */
  dispose(): void {
    this.abortTurns();
    if (this.healthTimer) clearTimeout(this.healthTimer);
    this.healthTimer = null;
    this.teardown();
  }

  private teardown(): void {
    if (this.nearbyTimer) clearInterval(this.nearbyTimer);
    this.nearbyTimer = null;
    this.nearby = null;
    if (this.snap.nearby) this.set({ nearby: null });
    void this.audioIo?.close().catch(() => {});
    this.audioIo = null;
    if (this.snap.audio) this.set({ audio: null });
    this.sender?.stop();
    this.phone?.stop();
    this.sender = null;
    this.phone = null;
    this.loopTools = null;
    this.impairer = null;
    this.transports = [];
    this.phoneProgram = new ReceiverProgram();
    this.sentProgram = new ReceiverProgram();
    this.sentTexts.clear();
    this.chipBySeq.clear();
    this.phoneBases.clear();
  }

  // ---------------------------------------------------------------------------------------
  // Link events

  private logFrame(side: "laptop" | "phone", direction: "out" | "in", f: Frame, bytes: number, at: number): void {
    const entry: FrameEntry = { id: ++this.ids, at, direction, side, type: frameTypeName(f.type), msgId: f.msgId, seq: f.seq, frag: f.frag > 0 || !f.last ? f.frag : null, bytes, peer: f.peer };
    this.set({ frames: [entry, ...this.snap.frames].slice(0, FRAME_LOG) });
  }

  private wireSender(link: SenderLink): void {
    link.events.on("frame", (e) => {
      if (e.direction === "in" && e.frame.dir === 0) return; // our own echo
      this.logFrame("laptop", e.direction, e.frame, e.bytes, e.at);
      if (e.direction === "in") this.set({ phoneBytes: this.snap.phoneBytes + e.bytes });
      const m = this.snap.message;
      if (e.direction === "out" && m && (e.frame.msgId === m.msgId || e.frame.type === FrameType.HELLO)) {
        this.set({ message: { ...m, airBytes: m.airBytes + e.bytes, startedAt: m.startedAt ?? performance.now() } });
      }
    });
    link.events.on("synced", () => this.set({ synced: true, blocked: false }));
    link.events.on("phone", (e) => {
      if (!this.phoneBases.has(e.address)) this.phoneBases.set(e.address, { base: "", acked: 0, resynced: false });
      this.refreshPhones();
      this.resync(e.address);
    });
    link.events.on("unanswered", () => this.refreshPhones());
    link.events.on("blocked", (e) =>
      e.room
        ? this.set({ blocked: true, error: "Receiver has a different Cicada version" })
        : this.set({ error: `Phone ${e.peer} has a different Cicada version and is left out; the other phones carry on` }),
    );
    link.events.on("statementSending", (e) => {
      if (this.gate && this.snap.loseArmed === e.name) {
        this.gate.dark = true;
        this.set({ loseArmed: null });
        this.turn("out", `✕ ${e.name} lost on purpose (rehearsal)`, "");
      }
      this.chipBySeq.set(`${e.msgId}:${e.seq}`, `${e.msgId}:${e.name}`);
      this.chip(`${e.msgId}:${e.name}`, { state: "sending", seq: e.seq });
    });
    link.events.on("statementSent", (e) => {
      if (this.gate) this.gate.dark = false;
      this.chip(`${e.msgId}:${e.name}`, { state: "sent" });
      const rec = this.sentTexts.get(e.msgId);
      const text = rec?.byName.get(e.name);
      if (rec && text !== undefined) {
        rec.bySeq.set(e.seq, text);
        // The mirror is the room: messages to one phone (its own answers, a resync) stay off it.
        if (rec.to === ALL_PHONES) {
          this.sentProgram.statement(e.msgId, e.seq, text, rec.patch);
          if (this.snap.transport !== "loopback") this.set({ mirror: this.sentProgram.display, mirrorStreaming: true });
        }
      }
    });
    link.events.on("statementDropped", (e) => this.chip(`${e.msgId}:${e.name}`, { state: "dropped", note: e.reason }));
    link.events.on("acked", (e) => {
      for (const c of this.snap.chips) if (c.key.startsWith(`${e.msgId}:`) && c.state !== "dropped") this.chip(c.key, { state: "acked" });
      const m = this.snap.message;
      if (m && m.msgId === e.msgId && m.doneAt === null) this.set({ message: { ...m, doneAt: performance.now() } });
      const rec = this.sentTexts.get(e.msgId);
      if (rec?.to === ALL_PHONES) {
        // What the laptop sent and a phone confirmed: the base of the next room turn.
        this.sentProgram.complete(e.msgId);
        if (this.snap.transport !== "loopback") this.set({ mirror: this.sentProgram.display, mirrorStreaming: false });
      }
      if (rec) {
        const texts = [...rec.bySeq.entries()].sort(([a], [b]) => a - b).map(([, t]) => t);
        const p = this.phoneBases.get(e.peer) ?? { base: "", acked: 0, resynced: false };
        this.phoneBases.set(e.peer, { ...p, base: applyMessage(p.base, texts, rec.patch), acked: p.acked + 1 });
      }
      this.refreshPhones();
    });
    link.events.on("nacked", (e) => {
      for (const seq of e.missing) {
        const key = this.chipBySeq.get(`${e.msgId}:${seq}`);
        if (key) this.chip(key, { state: "resent" });
      }
    });
    link.events.on("action", (e) => void this.onPhoneAction(e.peer, e.payload));
    link.events.on("rpcCall", (e) => void this.onPhoneCall(e.peer, e.msgId, e.callId, e.key, e.name, e.args));
    link.events.on("error", (e) => {
      if (e.source === "remote") this.set({ error: `Phone reported error ${e.code}: ${e.text}` });
    });
  }

  private wirePhone(link: ReceiverLink): void {
    link.events.on("frame", (e) => {
      if (e.direction === "out") this.logFrame("phone", "out", e.frame, e.bytes, e.at);
    });
    link.events.on("statement", (e) => {
      this.phoneProgram.statement(e.msgId, e.seq, e.text, e.patch);
      this.set({ mirror: this.phoneProgram.display, mirrorStreaming: true });
    });
    link.events.on("complete", (e) => {
      this.phoneProgram.complete(e.msgId);
      this.set({ mirror: this.phoneProgram.display, mirrorStreaming: false });
    });
    link.events.on("session", (e) => {
      if (e.reset) {
        this.phoneProgram.reset();
        this.set({ mirror: "" });
      }
    });
  }

  /** In loopback mode the mirror is the phone: its taps and tool calls go over the air. */
  phoneTools(): Record<string, ToolFunction> | null {
    return this.loopTools;
  }

  /** A tap in the loopback phone; `defaults` are the program's declared state values. */
  phoneAction(event: PhoneActionEvent, defaults: Readonly<Record<string, unknown>>): void {
    if (!travels(event)) return;
    void this.phone?.sendAction(actionPayload(event, defaults)).catch((err: unknown) => this.set({ error: `Action not delivered: ${String(err)}` }));
  }

  /** A18: the roster panel, from the link's roster and what each phone confirmed. */
  private refreshPhones(): void {
    const sender = this.sender;
    if (!sender) return;
    const present = new Set(sender.phones);
    const room = this.sentProgram.base;
    const phones: PhoneEntry[] = sender.roster
      .sort((a, b) => a - b)
      .map((address) => {
        const p = this.phoneBases.get(address);
        // Current: the room's every statement is on it (a phone's own answers may add more).
        // With nothing sent yet, nobody is behind.
        const current = room === "" || (!!p && applyMessage(p.base, splitStatements(room).map((st) => minify(st.text)), true) === p.base);
        return { address, state: present.has(address) ? "ok" : "away", acked: p?.acked ?? 0, current };
      });
    this.set({ phones });
  }

  /**
   * A18: a phone that joined after the first screen has nothing to apply patches to. It gets
   * the room's whole program, addressed to it alone, once.
   */
  private resync(address: number): void {
    const sender = this.sender;
    const p = this.phoneBases.get(address);
    const room = this.sentProgram.base;
    if (!sender || !p || p.base !== "" || p.resynced || room.trim() === "") return;
    p.resynced = true;
    const statements = splitStatements(room).map((st) => ({ name: st.name, text: minify(st.text) }));
    const rec: SentRecord = { patch: false, to: address, byName: new Map(statements.map((st) => [st.name, st.text])), bySeq: new Map() };
    const { msgId } = sender.send(statements, { patch: false, to: address });
    this.sentTexts.set(msgId, rec);
    this.turn("out", `> screen for phone ${address} (joined late)`, `${statements.length} stmts`);
  }

  private chip(key: string, patch: Partial<Chip>): void {
    const chips = this.snap.chips;
    const i = chips.findIndex((c) => c.key === key);
    if (i < 0) return;
    const next = [...chips];
    next[i] = { ...chips[i]!, ...patch };
    this.set({ chips: next });
  }

  private turn(direction: "out" | "in", text: string, detail: string): void {
    this.set({ turns: [...this.snap.turns, { id: ++this.ids, direction, text, detail }] });
  }

  // ---------------------------------------------------------------------------------------
  // Turns

  async sendPrompt(text: string): Promise<void> {
    if (this.snap.busy) return;
    if (!this.sender) {
      this.set({ error: this.snap.health ? "No link is running: pick one under Link." : "The agent server is not reachable yet." });
      return;
    }
    await this.queueTurn({ user: { text } }, `> ${text}`, ALL_PHONES);
  }

  /** Runs turns one after another: a tap from a second phone waits for the first one's answer. */
  private queueTurn(body: { user: { text: string } } | { action: unknown }, label: string | null, to: number): Promise<void> {
    const epoch = this.epoch;
    const run = this.turnChain.then(() => (epoch === this.epoch ? this.runTurn(body, label, to) : undefined));
    this.turnChain = run.catch(() => {});
    return run;
  }

  /** The program a phone holds: what it confirmed, or the room's if it has not confirmed anything yet. */
  private baseFor(to: number): string {
    if (to === ALL_PHONES) return this.sentProgram.base;
    return this.phoneBases.get(to)?.base || this.sentProgram.base;
  }

  private async onPhoneAction(peer: number, payload: unknown): Promise<void> {
    const p = (payload ?? {}) as { m?: string; c?: unknown; f?: unknown };
    this.turn("in", `< ACTION ${p.m ?? ""}${this.multi() ? ` (phone ${peer})` : ""}`, "");
    // A18: with two or more phones, a tap is that phone's own business: its answer goes to it
    // alone, from its own conversation. With one phone, the room is that phone, so the answer
    // joins the room's screen and conversation, as before A18. Otherwise the next prompt typed
    // on the laptop would be written without what the tap added (the clinic table, say), and
    // could take it off the phone's screen.
    const to = this.multi() ? peer : ALL_PHONES;
    // The phone left out every field still at its declared default; put them back for the model.
    const formState = formStateOf(p, stateDefaults(this.baseFor(to)));
    await this.queueTurn({ action: { message: p.m ?? "", context: p.c ?? null, formState } }, null, to);
  }

  /** More than one phone has been heard: logs name the phone. */
  private multi(): boolean {
    return (this.sender?.roster.length ?? 0) > 1;
  }

  private async onPhoneCall(peer: number, msgId: number, callId: number, key: string, name: string, args: unknown): Promise<void> {
    this.turn("in", `< RPC ${name}${this.multi() ? ` (phone ${peer})` : ""}`, "");
    try {
      const res = await fetch(`${this.api}/api/tool`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Namespaced by this console: the server's call cache is shared by every console using it.
        body: JSON.stringify({ name, args, callKey: `${this.sessionId}|${key}`, sessionId: this.sessionId }),
      });
      const r = (await res.json()) as { ok: true; data: unknown } | { ok: false; error: { message: string } };
      // Trimmed before it goes on the air: five rows, one decimal, declared fields (SPEC §13).
      const body = r.ok ? ({ ok: true, d: trimToolResult(name, r.data) } as const) : ({ ok: false, e: r.error.message } as const);
      this.turn("out", `> RPC ${name} ${r.ok ? brief(body.d) : `failed: ${r.error.message}`}`, "");
      this.sender?.sendRpcResult(peer, msgId, callId, body);
    } catch (err) {
      this.sender?.sendRpcResult(peer, msgId, callId, { ok: false, e: `server unreachable: ${String(err)}` });
    }
  }

  /** A18: one phone's own conversation on the server, forked from the room's. */
  private conversation(to: number): { sessionId: string; forkFrom?: string } {
    return to === ALL_PHONES ? { sessionId: this.sessionId } : { sessionId: `${this.sessionId}:${to}`, forkFrom: this.sessionId };
  }

  private async runTurn(body: { user: { text: string } } | { action: unknown }, label: string | null, to: number): Promise<void> {
    const sender = this.sender;
    if (!sender) return;
    if (label) this.turn("out", label, "");
    this.set({ busy: true, error: null });
    const abort = new AbortController();
    this.turnAbort = abort;
    let done = false;
    const base = this.baseFor(to);
    let pipeline: TurnPipeline | null = null;
    const rec: SentRecord = { patch: false, to, byName: new Map<string, string>(), bySeq: new Map() };
    const sentTexts: string[] = [];
    try {
      const res = await fetch(`${this.api}/api/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // The program the phone holds goes along: the server writes a patch against it (or a full
        // screen when it is empty), so both sides always agree on the mode and the context.
        body: JSON.stringify({ ...this.conversation(to), program: base, ...body }),
        signal: abort.signal,
      });
      if (!res.ok) throw new Error(`server answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
      for await (const ev of readSse(res, abort.signal)) {
        if (ev.event === "delta") {
          if (!pipeline) {
            const patch = base.trim() !== "";
            rec.patch = patch;
            pipeline = new TurnPipeline(base, patch, {
              open: () => {
                const m = sender.open({ patch, to });
                const stats: MessageStats = { msgId: m.msgId, mode: patch ? "patch" : "full", statements: 0, rawBytes: 0, codecBytes: 0, jsonRaw: 0, jsonDeflated: 0, airBytes: 0, startedAt: null, doneAt: null };
                this.sentTexts.set(m.msgId, rec);
                this.set({ message: stats, chips: [] });
                return m;
              },
              fix: (statement, errors) => this.fix(statement, errors, to, abort.signal, base),
              events: {
                queued: (s, fixed) => {
                  rec.byName.set(s.name, s.text);
                  sentTexts.push(s.text);
                  const m = this.snap.message!;
                  // The HUD's byte numbers come from @cicada/bench, the code `pnpm bench` runs (M10).
                  const b = measureMessage(base, sentTexts, rec.patch);
                  this.set({ message: { ...m, statements: b.statements, rawBytes: b.openuiRaw, codecBytes: b.codecA, jsonRaw: b.jsonRaw, jsonDeflated: b.jsonDeflated } });
                  const key = `${m.msgId}:${s.name}`;
                  const existing = this.snap.chips.find((c) => c.key === key);
                  if (existing) this.chip(key, { state: "queued", note: fixed ? "fixed" : "" });
                  else this.set({ chips: [...this.snap.chips, { key, name: s.name, state: "queued", seq: null, ...(fixed ? { note: "fixed" } : {}) }] });
                },
                fixing: (name) => this.upsertPendingChip(name, "fixing"),
                dropped: (name, errors) => this.upsertPendingChip(name, "dropped", errors.map((e) => e.message).join("; ")),
              },
            });
          }
          pipeline.push((JSON.parse(ev.data) as { text: string }).text);
        } else if (ev.event === "done") {
          done = true;
          const d = JSON.parse(ev.data) as { mode: string; ms: number; tokensOut: number | null; replayed?: { reason: string }; truncated?: boolean };
          if (d.truncated) this.set({ error: "The model ran out of tokens: the last statements it meant to write are missing." });
          const result = pipeline ? await pipeline.end() : { msgId: null, sent: [], dropped: [] };
          const m = this.snap.message;
          this.turn(
            "out",
            "",
            `${d.mode} · ${result.sent.length} stmts${result.dropped.length ? ` · ${result.dropped.length} dropped` : ""} · ${m?.codecBytes ?? 0} B · ${d.replayed ? `replayed (model ${d.replayed.reason})` : `model ${(d.ms / 1000).toFixed(1)} s`}`,
          );
        } else if (ev.event === "error") {
          done = true;
          const e = JSON.parse(ev.data) as { code: string; message: string };
          if (pipeline) await pipeline.end();
          this.set({ error: `${e.code}: ${e.message}` });
        }
      }
      if (!done && !abort.signal.aborted) {
        // The connection closed mid-answer: finish what arrived, so the phone gets its END.
        if (pipeline) await pipeline.end();
        this.set({ error: "The answer was cut off: the server closed the stream before it finished." });
      }
    } catch (err) {
      if (abort.signal.aborted) return; // Reset or a change of link: not an error
      if (pipeline) await pipeline.end().catch(() => {});
      const text = err instanceof StreamStalledError ? `The answer stalled: ${err.message}.` : err instanceof Error ? err.message : String(err);
      this.set({ error: text });
    } finally {
      if (this.turnAbort === abort) this.turnAbort = null;
      this.set({ busy: false });
    }
  }

  private upsertPendingChip(name: string, state: ChipState, note?: string): void {
    const msgId = this.snap.message?.msgId ?? 0;
    const key = `${msgId}:${name}`;
    if (this.snap.chips.some((c) => c.key === key)) this.chip(key, { state, ...(note ? { note } : {}) });
    else this.set({ chips: [...this.snap.chips, { key, name, state, seq: null, ...(note ? { note } : {}) }] });
  }

  private async fix(statement: string, errors: StatementError[], to: number, signal: AbortSignal, program: string): Promise<string> {
    const res = await fetch(`${this.api}/api/fix`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: this.conversation(to).sessionId, statement, errors, program }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    });
    if (!res.ok) return "";
    return ((await res.json()) as { statements?: string }).statements ?? "";
  }

  async reset(): Promise<void> {
    this.abortTurns();
    this.sender?.reset();
    this.phoneProgram.reset();
    this.sentProgram.reset();
    this.phoneBases.clear();
    await fetch(`${this.api}/api/reset`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Reset starts the demo over: the server's records too, so the first household is H-0042.
      body: JSON.stringify({ sessionId: this.sessionId, demoData: true }),
    }).catch(() => {});
    this.set({ turns: [], chips: [], frames: [], message: null, mirror: "", phoneBytes: 0, error: null, synced: false, phones: [] });
  }
}

interface SentRecord {
  patch: boolean;
  /** 0: every phone; otherwise the one phone it is for. */
  to: number;
  byName: Map<string, string>;
  bySeq: Map<number, string>;
}
