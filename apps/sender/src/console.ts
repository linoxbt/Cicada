// The sender console's state (SPEC §15): one object that owns the link, talks to the agent
// server, and publishes an immutable snapshot for React. Every number it shows is measured
// from frames and statements, never typed in.
//
// Transports: "audio" plays frames through the speaker and hears the phone through the
// microphone, with the settings the server reports from .env; "loopback" runs the phone's
// link in this page (the mirror is that phone's display, and its taps and tool calls travel
// back over the simulated air); "broadcast" talks to the receiver app in another tab. With
// audio and broadcast, the mirror shows what was sent.

import { measureMessage } from "@cicada/bench";
import { READ_ONLY_TOOLS, TOOL_NAMES, trimToolResult } from "@cicada/library/tools";
import {
  type PhoneActionEvent,
  ReceiverLink,
  ReceiverProgram,
  SenderLink,
  type ToolFunction,
  actionPayload,
  formStateOf,
  phoneToolProvider,
  travels,
} from "@cicada/link";
import { type Frame, FrameType, frameTypeName, hash4FromHex } from "@cicada/protocol";
import { BroadcastChannelTransport, Impairer, type Impairment, type Transport, createLoopbackPair, realClock } from "@cicada/transport";
import type { AudioTransport } from "@cicada/transport-audio";
import type { AudioConfig } from "@cicada/transport-audio/config";
import { protocolId } from "@cicada/transport-audio/protocols";
import { type WebAudioIO, createWebAudioTransport } from "@cicada/transport-audio/web";
import { TurnPipeline } from "./pipeline";
import { readSse } from "./sse";
import { type StatementError, stateDefaults } from "./validate";

export type TransportKind = "audio" | "loopback" | "broadcast";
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
  bytes: number;
}

export interface Health {
  ok: boolean;
  model: string;
  replay: boolean;
  libraryHash: string;
  dictId: number;
  dictHash: string;
  link: AudioConfig;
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
  /** Queued statement texts by msgId and name, for the broadcast-mode mirror. */
  private sentTexts = new Map<number, { patch: boolean; byName: Map<string, string> }>();
  private chipBySeq = new Map<string, string>();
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
    try {
      const res = await fetch(`${this.api}/api/health`);
      const health = (await res.json()) as Health;
      this.set({ health, healthError: health.ok ? null : "No model configured on the server: set NEBIUS_API_KEY and NEBIUS_MODEL, or start it with DEMO_REPLAY=1" });
    } catch (err) {
      this.set({ healthError: `Agent server unreachable: ${String(err)}` });
      return;
    }
    await this.connect(this.snap.transport);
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
    } else {
      const t = new BroadcastChannelTransport({ mtu, impairment: { ...this.snap.impairment } });
      this.impairer = t.impairer;
      senderTransport = t;
      this.transports = [t];
    }
    this.gate = new OutboundGate(senderTransport);
    this.sender = new SenderLink({
      transport: this.gate,
      hello: { ...this.identity(health), protocolId: protocolId(health.link.protocol) },
    });
    this.wireSender(this.sender);
    if (this.phone) await this.phone.start();
    try {
      await this.sender.start();
    } catch (err) {
      this.set({ audio: this.snap.audio && { ...this.snap.audio, mic: "failed" }, error: `Microphone failed: ${String(err instanceof Error ? err.message : err)}` });
      return;
    }
    if (kind === "audio" && this.audioIo) {
      const io = this.audioIo;
      this.set({ audio: this.snap.audio && { ...this.snap.audio, mic: "on", sampleRate: io.sampleRate, device: io.device?.label ?? null, processing: io.device?.processing ?? [] } });
    }
    this.set({ synced: false, blocked: false, chips: [], frames: [], message: null, mirror: "", phoneBytes: 0 });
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

  private teardown(): void {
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
  }

  // ---------------------------------------------------------------------------------------
  // Link events

  private logFrame(side: "laptop" | "phone", direction: "out" | "in", f: Frame, bytes: number, at: number): void {
    const entry: FrameEntry = { id: ++this.ids, at, direction, side, type: frameTypeName(f.type), msgId: f.msgId, seq: f.seq, bytes };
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
    link.events.on("synced", () => this.set({ synced: true }));
    link.events.on("blocked", () => this.set({ blocked: true, error: "Receiver has a different Cicada version" }));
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
        this.sentProgram.statement(e.msgId, e.seq, text, rec.patch);
        if (this.snap.transport !== "loopback") this.set({ mirror: this.sentProgram.display, mirrorStreaming: true });
      }
    });
    link.events.on("statementDropped", (e) => this.chip(`${e.msgId}:${e.name}`, { state: "dropped", note: e.reason }));
    link.events.on("acked", (e) => {
      for (const c of this.snap.chips) if (c.key.startsWith(`${e.msgId}:`) && c.state !== "dropped") this.chip(c.key, { state: "acked" });
      const m = this.snap.message;
      if (m && m.msgId === e.msgId && m.doneAt === null) this.set({ message: { ...m, doneAt: performance.now() } });
      // What the laptop sent and the phone confirmed: the base of the next turn in every mode.
      this.sentProgram.complete(e.msgId);
      if (this.snap.transport !== "loopback") this.set({ mirror: this.sentProgram.display, mirrorStreaming: false });
    });
    link.events.on("nacked", (e) => {
      for (const seq of e.missing) {
        const key = this.chipBySeq.get(`${e.msgId}:${seq}`);
        if (key) this.chip(key, { state: "resent" });
      }
    });
    link.events.on("action", (e) => void this.onPhoneAction(e.payload));
    link.events.on("rpcCall", (e) => void this.onPhoneCall(e.msgId, e.callId, e.key, e.name, e.args));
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
    await this.runTurn({ user: { text } }, `> ${text}`);
  }

  private async onPhoneAction(payload: unknown): Promise<void> {
    const p = (payload ?? {}) as { m?: string; c?: unknown; f?: unknown };
    this.turn("in", `< ACTION ${p.m ?? ""}`, "");
    // The phone left out every field still at its declared default; put them back for the model.
    const formState = formStateOf(p, stateDefaults(this.sentProgram.base));
    await this.runTurn({ action: { message: p.m ?? "", context: p.c ?? null, formState } }, null);
  }

  private async onPhoneCall(msgId: number, callId: number, key: string, name: string, args: unknown): Promise<void> {
    this.turn("in", `< RPC ${name}`, "");
    try {
      const res = await fetch(`${this.api}/api/tool`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, args, callKey: key }),
      });
      const r = (await res.json()) as { ok: true; data: unknown } | { ok: false; error: { message: string } };
      // Trimmed before it goes on the air: five rows, one decimal, declared fields (SPEC §13).
      const body = r.ok ? ({ ok: true, d: trimToolResult(name, r.data) } as const) : ({ ok: false, e: r.error.message } as const);
      this.turn("out", `> RPC ${name} ${r.ok ? brief(body.d) : `failed: ${r.error.message}`}`, "");
      this.sender?.sendRpcResult(msgId, callId, body);
    } catch (err) {
      this.sender?.sendRpcResult(msgId, callId, { ok: false, e: `server unreachable: ${String(err)}` });
    }
  }

  private async runTurn(body: { user: { text: string } } | { action: unknown }, label: string | null): Promise<void> {
    const sender = this.sender;
    if (!sender || this.snap.busy) return;
    if (label) this.turn("out", label, "");
    this.set({ busy: true, error: null });
    const base = this.sentProgram.base;
    let pipeline: TurnPipeline | null = null;
    const rec = { patch: false, byName: new Map<string, string>() };
    const sentTexts: string[] = [];
    try {
      const res = await fetch(`${this.api}/api/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: this.sessionId, ...body }),
      });
      if (!res.ok) throw new Error(`server answered ${res.status}: ${await res.text()}`);
      for await (const ev of readSse(res)) {
        if (ev.event === "delta") {
          if (!pipeline) {
            const patch = base.trim() !== "";
            rec.patch = patch;
            pipeline = new TurnPipeline(base, patch, {
              open: () => {
                const m = sender.open({ patch });
                const stats: MessageStats = { msgId: m.msgId, mode: patch ? "patch" : "full", statements: 0, rawBytes: 0, codecBytes: 0, jsonRaw: 0, jsonDeflated: 0, airBytes: 0, startedAt: null, doneAt: null };
                this.sentTexts.set(m.msgId, rec);
                this.set({ message: stats, chips: [] });
                return m;
              },
              fix: (statement, errors) => this.fix(statement, errors),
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
          const d = JSON.parse(ev.data) as { mode: string; ms: number; tokensOut: number | null; replayed?: { reason: string } };
          const result = pipeline ? await pipeline.end() : { msgId: null, sent: [], dropped: [] };
          const m = this.snap.message;
          this.turn(
            "out",
            "",
            `${d.mode} · ${result.sent.length} stmts${result.dropped.length ? ` · ${result.dropped.length} dropped` : ""} · ${m?.codecBytes ?? 0} B · ${d.replayed ? `replayed (model ${d.replayed.reason})` : `model ${(d.ms / 1000).toFixed(1)} s`}`,
          );
        } else if (ev.event === "error") {
          const e = JSON.parse(ev.data) as { code: string; message: string };
          if (pipeline) await pipeline.end();
          this.set({ error: `${e.code}: ${e.message}` });
        }
      }
    } catch (err) {
      this.set({ error: String(err) });
    } finally {
      this.set({ busy: false });
    }
  }

  private upsertPendingChip(name: string, state: ChipState, note?: string): void {
    const msgId = this.snap.message?.msgId ?? 0;
    const key = `${msgId}:${name}`;
    if (this.snap.chips.some((c) => c.key === key)) this.chip(key, { state, ...(note ? { note } : {}) });
    else this.set({ chips: [...this.snap.chips, { key, name, state, seq: null, ...(note ? { note } : {}) }] });
  }

  private async fix(statement: string, errors: StatementError[]): Promise<string> {
    const res = await fetch(`${this.api}/api/fix`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: this.sessionId, statement, errors }),
    });
    if (!res.ok) return "";
    return ((await res.json()) as { statements?: string }).statements ?? "";
  }

  async reset(): Promise<void> {
    this.sender?.reset();
    this.phoneProgram.reset();
    this.sentProgram.reset();
    await fetch(`${this.api}/api/reset`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Reset starts the demo over: the server's records too, so the first household is H-0042.
      body: JSON.stringify({ sessionId: this.sessionId, demoData: true }),
    }).catch(() => {});
    this.set({ turns: [], chips: [], frames: [], message: null, mirror: "", phoneBytes: 0, error: null, synced: false });
  }
}
