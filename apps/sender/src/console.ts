// The sender console's state (SPEC §15): one object that owns the link, talks to the agent
// server, and publishes an immutable snapshot for React. Every number it shows is measured
// from frames and statements, never typed in.
//
// Transports: "loopback" runs the phone's link in this page (the mirror is that phone's
// display, and its taps and tool calls travel back over the simulated air); "broadcast"
// talks to the receiver app in another tab, and the mirror shows what was sent.

import { ReceiverLink, ReceiverProgram, SenderLink } from "@cicada/link";
import { type Frame, FrameType, encodeA, frameTypeName, hash4FromHex } from "@cicada/protocol";
import { BroadcastChannelTransport, type Impairer, type Impairment, type Transport, createLoopbackPair } from "@cicada/transport";
import { TurnPipeline } from "./pipeline";
import { readSse } from "./sse";
import type { StatementError } from "./validate";

export type TransportKind = "loopback" | "broadcast";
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
  link: { protocol: string; dss: boolean; volume: number; frameMax: number };
}

export interface MessageStats {
  msgId: number;
  mode: "full" | "patch";
  statements: number;
  rawBytes: number;
  codecBytes: number;
  airBytes: number;
  startedAt: number | null;
  doneAt: number | null;
}

export interface Snapshot {
  transport: TransportKind;
  impairment: Impairment;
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
const PROTOCOL_IDS: Record<string, number> = {
  AUDIBLE_NORMAL: 0,
  AUDIBLE_FAST: 1,
  AUDIBLE_FASTEST: 2,
  ULTRASOUND_NORMAL: 3,
  ULTRASOUND_FAST: 4,
  ULTRASOUND_FASTEST: 5,
};

export class SenderConsole {
  private snap: Snapshot;
  private listeners = new Set<() => void>();
  private scheduled = false;
  private ids = 0;
  private sender: SenderLink | null = null;
  private phone: ReceiverLink | null = null;
  private phoneProgram = new ReceiverProgram();
  private sentProgram = new ReceiverProgram();
  private impairer: Impairer | null = null;
  private transports: Transport[] = [];
  /** Queued statement texts by msgId and name, for the broadcast-mode mirror. */
  private sentTexts = new Map<number, { patch: boolean; byName: Map<string, string> }>();
  private chipBySeq = new Map<string, string>();
  private sessionId = `console-${Math.random().toString(36).slice(2, 10)}`;

  constructor(private readonly api = "") {
    this.snap = {
      transport: "loopback",
      impairment: { loss: 0, reorder: 0, duplicate: 0 },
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

  private async connect(kind: TransportKind): Promise<void> {
    const health = this.snap.health;
    if (!health) return;
    this.teardown();
    const mtu = health.link.frameMax;
    let senderTransport: Transport;
    if (kind === "loopback") {
      const pair = createLoopbackPair({ mtu, impairment: { ...this.snap.impairment } });
      this.impairer = pair.impairer;
      senderTransport = pair.a;
      this.phone = new ReceiverLink({ transport: pair.b, identity: this.identity(health) });
      this.wirePhone(this.phone);
      this.transports = [pair.a, pair.b];
    } else {
      const t = new BroadcastChannelTransport({ mtu, impairment: { ...this.snap.impairment } });
      this.impairer = t.impairer;
      senderTransport = t;
      this.transports = [t];
    }
    this.sender = new SenderLink({
      transport: senderTransport,
      hello: { ...this.identity(health), protocolId: PROTOCOL_IDS[health.link.protocol] ?? 1 },
    });
    this.wireSender(this.sender);
    if (this.phone) await this.phone.start();
    await this.sender.start();
    this.set({ synced: false, blocked: false, chips: [], frames: [], message: null, mirror: "", phoneBytes: 0 });
  }

  private identity(h: Health) {
    return { libHash: hash4FromHex(h.libraryHash), dictId: h.dictId, dictHash: hash4FromHex(h.dictHash) };
  }

  private teardown(): void {
    this.sender?.stop();
    this.phone?.stop();
    this.sender = null;
    this.phone = null;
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
      this.chipBySeq.set(`${e.msgId}:${e.seq}`, `${e.msgId}:${e.name}`);
      this.chip(`${e.msgId}:${e.name}`, { state: "sending", seq: e.seq });
    });
    link.events.on("statementSent", (e) => {
      this.chip(`${e.msgId}:${e.name}`, { state: "sent" });
      const rec = this.sentTexts.get(e.msgId);
      const text = rec?.byName.get(e.name);
      if (rec && text !== undefined) {
        this.sentProgram.statement(e.msgId, e.seq, text, rec.patch);
        if (this.snap.transport === "broadcast") this.set({ mirror: this.sentProgram.display, mirrorStreaming: true });
      }
    });
    link.events.on("statementDropped", (e) => this.chip(`${e.msgId}:${e.name}`, { state: "dropped", note: e.reason }));
    link.events.on("acked", (e) => {
      for (const c of this.snap.chips) if (c.key.startsWith(`${e.msgId}:`) && c.state !== "dropped") this.chip(c.key, { state: "acked" });
      const m = this.snap.message;
      if (m && m.msgId === e.msgId && m.doneAt === null) this.set({ message: { ...m, doneAt: performance.now() } });
      if (this.snap.transport === "broadcast") {
        this.sentProgram.complete(e.msgId);
        this.set({ mirror: this.sentProgram.display, mirrorStreaming: false });
      }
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
  phoneTools(): Record<string, (args: Record<string, unknown>) => Promise<unknown>> | null {
    const phone = this.phone;
    if (!phone) return null;
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = (await phone.call(name, args)) as { ok: boolean; d?: unknown; e?: string };
      if (!r.ok) throw new Error(r.e ?? "tool failed");
      return r.d;
    };
    return {
      register_household: (a) => call("register_household", a),
      list_clinics: (a) => call("list_clinics", a),
      relief_stock: (a) => call("relief_stock", a),
      registrations_summary: (a) => call("registrations_summary", a),
    };
  }

  phoneAction(message: string, context: unknown, formState: unknown): void {
    const payload: Record<string, unknown> = { t: "c", m: message };
    if (context !== undefined && context !== null) payload.c = context;
    if (formState && typeof formState === "object" && Object.keys(formState).length) payload.f = formState;
    void this.phone?.sendAction(payload).catch((err: unknown) => this.set({ error: `Action not delivered: ${String(err)}` }));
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
    await this.runTurn({ action: { message: p.m ?? "", context: p.c ?? null, formState: p.f ?? {} } }, null);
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
      this.sender?.sendRpcResult(msgId, callId, r.ok ? { ok: true, d: r.data } : { ok: false, e: r.error.message });
    } catch (err) {
      this.sender?.sendRpcResult(msgId, callId, { ok: false, e: `server unreachable: ${String(err)}` });
    }
  }

  private async runTurn(body: { user: { text: string } } | { action: unknown }, label: string | null): Promise<void> {
    const sender = this.sender;
    if (!sender || this.snap.busy) return;
    if (label) this.turn("out", label, "");
    this.set({ busy: true, error: null });
    const base = this.snap.transport === "loopback" ? this.phoneProgram.base : this.sentProgram.base;
    let pipeline: TurnPipeline | null = null;
    const rec = { patch: false, byName: new Map<string, string>() };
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
                const stats: MessageStats = { msgId: m.msgId, mode: patch ? "patch" : "full", statements: 0, rawBytes: 0, codecBytes: 0, airBytes: 0, startedAt: null, doneAt: null };
                this.sentTexts.set(m.msgId, rec);
                this.set({ message: stats, chips: [] });
                return m;
              },
              fix: (statement, errors) => this.fix(statement, errors),
              events: {
                queued: (s, fixed) => {
                  rec.byName.set(s.name, s.text);
                  const m = this.snap.message!;
                  this.set({
                    message: { ...m, statements: m.statements + 1, rawBytes: m.rawBytes + new TextEncoder().encode(s.text).length, codecBytes: m.codecBytes + encodeA(s.text).bytes.length },
                  });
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
          const d = JSON.parse(ev.data) as { mode: string; ms: number; tokensOut: number | null };
          const result = pipeline ? await pipeline.end() : { msgId: null, sent: [], dropped: [] };
          const m = this.snap.message;
          this.turn(
            "out",
            "",
            `${d.mode} · ${result.sent.length} stmts${result.dropped.length ? ` · ${result.dropped.length} dropped` : ""} · ${m?.codecBytes ?? 0} B · model ${(d.ms / 1000).toFixed(1)} s`,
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
      body: JSON.stringify({ sessionId: this.sessionId }),
    }).catch(() => {});
    this.set({ turns: [], chips: [], frames: [], message: null, mirror: "", phoneBytes: 0, error: null, synced: false });
  }
}
