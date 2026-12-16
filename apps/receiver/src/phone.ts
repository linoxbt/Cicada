// The phone's state (SPEC §12, §13, §15): the link, the program it renders, the status bar and
// the details sheet. A small external store for useSyncExternalStore; React only draws it.

import { measureMessage, type ScreenBytes } from "@cicada/bench";
import { library } from "@cicada/library";
import { libraryHash } from "@cicada/library/hash";
import { READ_ONLY_TOOLS, TOOL_NAMES } from "@cicada/library/tools";
import {
  FAST_TIMING,
  type PhoneActionEvent,
  ReceiverLink,
  ReceiverProgram,
  type ToolFunction,
  OPEN_URL,
  actionPayload,
  phoneToolProvider,
  travels,
} from "@cicada/link";
import { DICT_ID, DICT_SHA256, ErrorCode, type Frame, FrameType, frameTypeName, hash4FromHex } from "@cicada/protocol";
import { BroadcastChannelTransport, type Impairment, NO_IMPAIRMENT, type SocketState, type Transport, WebBluetoothTransport, WebSocketTransport, hasWebBluetooth, hubUrl } from "@cicada/transport";
import type { AudioTransport } from "@cicada/transport-audio";
import { ScreenWakeLock, type WebAudioIO, createWebAudioTransport } from "@cicada/transport-audio/web";
import { type AudioConfig, audioConfigFromQuery } from "@cicada/transport-audio/config";
import { protocolLabel } from "@cicada/transport-audio/protocols";
import { type PhoneIdentity, loadIdentity, saveIdentity } from "./identity";
import { browserStorage, clear, load, type Saved, save } from "./persist";
import { FLASH_MS, resumeFlashes, type Status, type StatusInput, statusOf } from "./status";

/** Sound (the product), or two tabs of one browser (development and the Gate B test). */
/** A18: sound, another tab, the laptop's Wi-Fi hub, or Bluetooth to the laptop. */
export type TransportKind = "audio" | "broadcast" | "wifi" | "bluetooth";
const KINDS: readonly TransportKind[] = ["audio", "broadcast", "wifi", "bluetooth"];

/** How the status bar names each nearby link. */
const VIA: Partial<Record<TransportKind, string>> = { wifi: "over Wi-Fi", bluetooth: "by Bluetooth" };

export interface PhoneOptions {
  transport: TransportKind;
  /** The audio settings; frameMax is also the frame size limit on the broadcast transport. */
  audio: AudioConfig;
  /** Simulated loss on what this phone hears (broadcast only: development and Gate B). */
  impairment: Impairment;
  /** A18: the Wi-Fi hub's address (ws:// or wss://), when it is not this page's own host. */
  hub?: string;
}

/**
 * Reads the page URL over the build's settings: ?transport=broadcast for two tabs (default:
 * sound); ?protocol=, ?dss=, ?volume=, ?frameMax= (or ?mtu=) to match a laptop that runs
 * other settings; ?loss=, ?reorder=, ?dup= to impair the broadcast transport.
 */
/** What went wrong starting a link, in the words the phone shows. */
function startError(kind: TransportKind, err: unknown): Partial<Snapshot> {
  const msg = String(err instanceof Error ? err.message : err);
  const name = err instanceof DOMException ? err.name : "";
  if (kind === "bluetooth") {
    if (name === "NotFoundError") return { link: null, error: "No laptop picked. Make sure the laptop runs Cicada with Bluetooth on, then try again." };
    return { link: null, error: `Bluetooth failed: ${msg}` };
  }
  if (kind === "wifi") return { link: null, error: `Wi-Fi link failed: ${msg}. Open this page from the laptop's address on the same network.` };
  const denied = name === "NotAllowedError" || name === "SecurityError";
  return { mic: denied ? "denied" : "failed", error: denied ? "Microphone blocked. Allow it in the browser's site settings, then reload." : `Microphone failed: ${msg}` };
}

export function optionsFromUrl(search: string, audio: AudioConfig): PhoneOptions {
  const q = new URLSearchParams(search);
  const num = (k: string, d: number, max: number) => {
    const v = Number(q.get(k));
    return q.has(k) && Number.isFinite(v) ? Math.min(Math.max(v, 0), max) : d;
  };
  const config = audioConfigFromQuery(search, audio);
  if (q.has("mtu")) config.frameMax = Math.round(num("mtu", config.frameMax, 140));
  return {
    transport: (KINDS as readonly string[]).includes(q.get("transport") ?? "") ? (q.get("transport") as TransportKind) : "audio",
    audio: config,
    impairment: { ...NO_IMPAIRMENT, loss: num("loss", 0, 0.9), reorder: num("reorder", 0, 0.9), duplicate: num("dup", 0, 0.9) },
    ...(q.get("hub") ? { hub: q.get("hub")! } : {}),
  };
}

/** The microphone: off until a tap starts it (browsers allow audio only after a gesture). */
export type MicState = "off" | "starting" | "on" | "denied" | "failed";

export type ChipState = "arrived" | "asked" | "missing";

export interface Chip {
  seq: number;
  name: string;
  state: ChipState;
}

export interface FrameEntry {
  id: number;
  direction: "in" | "out";
  type: string;
  msgId: number;
  seq: number;
  /** Fragment index, or null for a frame that is not part of a split statement. */
  frag: number | null;
  bytes: number;
}

export interface Snapshot {
  ready: boolean;
  transport: TransportKind;
  /** A18: Wi-Fi or Bluetooth: the connection's state and, for Bluetooth, the laptop picked. */
  link: { state: SocketState; device: string | null } | null;
  /** This browser can use Bluetooth (Chrome on Android; not Safari). */
  canBluetooth: boolean;
  /** Audio only: the microphone, its level against the busy threshold (0–1+), and the settings. */
  mic: MicState;
  micLevel: number;
  /** `processing`: voice-processing flags the browser left on (SPEC §19); any one of them can stop decodes. */
  audio: { settings: string; device: string | null; sampleRate: number | null; wakeLock: boolean; processing: string[] } | null;
  online: boolean;
  /** The channel is busy (someone is transmitting): the live dot. */
  level: boolean;
  status: Status;
  /** Bytes heard for the message on screen. */
  bytesIn: number;
  /** The byte HUD for the message on screen (SPEC §15): the same numbers as the console's. */
  bytes: ScreenBytes | null;
  bytesOut: number;
  program: string;
  streaming: boolean;
  chips: Chip[];
  frames: FrameEntry[];
  session: number | null;
  /** A18: this phone's address in the room (1-254). */
  address: number;
  /** A short note over the screen, such as "Link saved for later" (SPEC §13). */
  toast: string | null;
  versions: { library: string; dictionary: string };
  /**
   * The laptop runs a different Cicada build (library or dictionary): the phone refuses its
   * session, so nothing will arrive until one side is updated. Shown as a blocking notice.
   */
  mismatch: string | null;
  error: string | null;
}

const FRAME_LOG = 60;
const NAME = /^\s*(\$?[A-Za-z_]\w*)\s*=/;

export class Phone {
  private snap: Snapshot;
  private readonly listeners = new Set<() => void>();
  private link: ReceiverLink | null = null;
  private transport: Transport | null = null;
  private readonly program: ReceiverProgram;
  /** Where the phone saves its screen, form and session (SPEC §12); null: not saved. */
  private readonly storage: ReturnType<typeof browserStorage>;
  /** A18: this phone's address and nonce, kept across reloads and builds. */
  private identity: PhoneIdentity;
  /** What the last visit saved, until open() has checked it belongs to this build. */
  private restored: Saved | null;
  private formState: Record<string, unknown> = {};
  /**
   * What a Renderer that mounts now starts from. It changes only when the screen is cleared, never
   * on a keystroke: OpenUI re-initialises its form store whenever this value changes (audit A4).
   */
  private mountState: Record<string, unknown> = {};
  /** This build's library hash, once open() has computed it. */
  private libSha = "";
  private status: Omit<StatusInput, "now"> = { receiving: null, waitingFor: null, sending: null, completed: null, newSessionAt: null, unsyncedAt: null };
  private sendStartedAt = 0;
  /** The message on screen: its statements by seq and the base it lands on, for the byte HUD. */
  private readonly msgTexts = new Map<number, string>();
  private msgBase = "";
  private msgPatch = false;
  private asked = new Set<number>();
  private msgId: number | null = null;
  private ids = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private tools: Record<string, ToolFunction> = {};
  private starting = false;
  /** Wi-Fi: the next attempt to reach the hub after a failed start. */
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private audio: { transport: AudioTransport; io: WebAudioIO; wake: ScreenWakeLock } | null = null;

  constructor(
    readonly options: PhoneOptions,
    storage: ReturnType<typeof browserStorage> = browserStorage(),
  ) {
    this.storage = storage;
    this.identity = loadIdentity(storage);
    this.restored = load(storage);
    this.program = new ReceiverProgram(this.restored?.program ?? "");
    this.formState = this.restored?.formState ?? {};
    this.mountState = this.formState;
    this.snap = {
      ready: false,
      transport: options.transport,
      link: null,
      canBluetooth: hasWebBluetooth(),
      mic: "off",
      micLevel: 0,
      audio:
        options.transport === "audio"
          ? { settings: `${protocolLabel(options.audio.protocol)} · DSS ${options.audio.dss ? "on" : "off"} · ${options.audio.frameMax} B`, device: null, sampleRate: null, wakeLock: false, processing: [] }
          : null,
      online: typeof navigator === "undefined" ? true : navigator.onLine,
      level: false,
      status: statusOf({ ...this.status, now: Date.now() }),
      bytesIn: 0,
      bytes: null,
      bytesOut: 0,
      program: this.restored?.program ?? "",
      streaming: false,
      chips: [],
      frames: [],
      session: this.restored?.session ?? null,
      address: this.identity.address,
      toast: null,
      versions: { library: "", dictionary: `#${DICT_ID} ${DICT_SHA256.slice(0, 8)}` },
      mismatch: null,
      error: null,
    };
  }

  /**
   * The form state for a Renderer that mounts now: what the last visit saved, or {} once a new
   * session or another build cleared the screen (the old values must not reappear in a new form).
   */
  get initialState(): Record<string, unknown> {
    return this.mountState;
  }

  /** The Renderer's state changed (a field was typed in): save it with the screen. */
  stateChanged(state: Record<string, unknown>): void {
    this.formState = state;
    this.persist();
  }

  private persist(): void {
    const session = this.link?.sessionByte ?? this.snap.session;
    const library = this.libSha || this.restored?.library;
    if (session === null || !library) return;
    save(this.storage, { program: this.program.base, session, library, formState: this.formState });
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };

  snapshot = (): Snapshot => this.snap;

  private set(patch: Partial<Snapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const l of this.listeners) l();
  }

  private refreshStatus(): void {
    const via = VIA[this.options.transport];
    const link = via && this.snap.link ? { via, state: this.snap.link.state } : null;
    this.set({ status: statusOf({ ...this.status, link, now: Date.now() }) });
  }

  private setStatus(patch: Partial<Omit<StatusInput, "now">>): void {
    this.status = { ...this.status, ...patch };
    this.refreshStatus();
  }

  /** The tools the program's Query/Mutation calls run: every one runs on the laptop. */
  toolProvider(): Record<string, ToolFunction> {
    return this.tools;
  }

  /** True when start() must run inside a tap: the microphone and speaker need a user gesture. */
  get needsGesture(): boolean {
    return this.options.transport === "audio" || this.options.transport === "bluetooth";
  }

  /**
   * A18: switch to Bluetooth and connect. Call it from a tap: the browser shows its device
   * picker. Works offline, so the installed app can use it in airplane mode with Bluetooth on.
   */
  async useBluetooth(): Promise<void> {
    if (this.link || this.starting) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.options.transport = "bluetooth";
    this.set({ transport: "bluetooth", audio: null, error: null });
    await this.start();
  }

  async start(): Promise<void> {
    if (this.link || this.starting) return;
    this.starting = true;
    try {
      await this.open();
    } finally {
      this.starting = false;
    }
  }

  private async open(): Promise<void> {
    // What this build can render and decode, sent back in HELLO_ACK and checked against HELLO.
    const lib = await libraryHash(library.toJSONSchema());
    this.libSha = lib.sha256;
    if (this.restored && this.restored.library !== lib.sha256) {
      // Saved by another build: its program may not render here, and its session is the old one's.
      clear(this.storage);
      this.restored = null;
      this.formState = {};
      this.mountState = {};
      this.program.reset();
      this.set({ program: "", session: null });
    }
    const kind = this.options.transport;
    const transport = this.makeTransport(kind);
    const fast = kind === "wifi" || kind === "bluetooth";
    const link = new ReceiverLink({
      ...(fast ? { timing: FAST_TIMING } : {}),
      transport,
      identity: { libHash: hash4FromHex(lib.sha256), dictId: DICT_ID, dictHash: hash4FromHex(DICT_SHA256) },
      persistedSession: this.restored?.session ?? null,
      address: this.identity.address,
      nonce: this.identity.nonce,
      counters: this.identity.counters,
    });
    this.transport = transport;
    this.link = link;
    this.tools = phoneToolProvider(link, TOOL_NAMES, { readOnly: READ_ONLY_TOOLS });
    this.wire(link, transport);
    try {
      await link.start();
    } catch (err) {
      link.stop();
      this.link = null;
      this.transport = null;
      // Nothing half-open stays behind: a second tap gets a fresh microphone and wake lock.
      this.audio?.wake.release();
      void this.audio?.io.close().catch(() => {});
      this.audio = null;
      this.set(startError(kind, err));
      if (kind === "wifi") {
        // No tap needed for Wi-Fi: keep trying, so a phone opened before the laptop joins later.
        this.set({ error: `${this.snap.error} Trying again…` });
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          void this.start();
        }, 3000);
      }
      return;
    }
    if (this.audio) await this.audioStarted();
    this.timer = setInterval(() => this.refreshStatus(), 500);
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.onNetwork);
      window.addEventListener("offline", this.onNetwork);
    }
    this.set({ ready: true, error: null, versions: { ...this.snap.versions, library: `${lib.version} ${lib.sha256.slice(0, 8)}` } });
  }

  private makeTransport(kind: TransportKind): Transport {
    const mtu = this.options.audio.frameMax;
    const impairment = { ...this.options.impairment };
    if (kind === "audio") return this.audioTransport();
    if (kind === "broadcast") return new BroadcastChannelTransport({ mtu, impairment });
    const t =
      kind === "wifi"
        ? new WebSocketTransport({ url: this.options.hub ?? hubUrl(location.href, "phone"), mtu, impairment })
        : new WebBluetoothTransport({ mtu, impairment });
    this.set({ link: { state: "connecting", device: null } });
    t.onState((state) => {
      this.set({ link: { state, device: t instanceof WebBluetoothTransport ? t.deviceName : null } });
      this.refreshStatus();
    });
    return t;
  }

  /** Builds the sound transport; the AudioContext it creates may start because a tap led here. */
  private audioTransport(): Transport {
    this.set({ mic: "starting", error: null });
    const { transport, io } = createWebAudioTransport(this.options.audio);
    this.audio = { transport, io, wake: new ScreenWakeLock() };
    return transport;
  }

  private async audioStarted(): Promise<void> {
    const a = this.audio;
    if (!a) return;
    let last = 0;
    a.transport.onLevel((l) => {
      const now = Date.now();
      if (now - last < 100) return; // ten updates a second are plenty for a dot
      last = now;
      this.set({ micLevel: l.threshold > 0 ? l.level / l.threshold : 0 });
    });
    const wakeLock = await a.wake.acquire();
    this.set({ mic: "on", audio: { ...this.snap.audio!, device: a.io.device?.label ?? null, sampleRate: a.io.sampleRate, wakeLock, processing: a.io.device?.processing ?? [] } });
  }

  stop(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.audio?.wake.release();
    void this.audio?.io.close().catch(() => {});
    this.audio = null;
    this.link?.stop();
    this.link = null;
    this.transport = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.onNetwork);
      window.removeEventListener("offline", this.onNetwork);
    }
  }

  private onNetwork = (): void => this.set({ online: navigator.onLine });

  /** A tap in the generated UI. `defaults` are the program's declared state values. */
  action(event: PhoneActionEvent, defaults: Readonly<Record<string, unknown>>): void {
    if (!travels(event)) {
      // A link: the phone is offline, so it is kept for later and costs no air (SPEC §13).
      if (event.type === OPEN_URL) this.showToast("Link saved for later");
      return;
    }
    const link = this.link;
    if (!link) return;
    link.sendAction(actionPayload(event, defaults)).catch((err: unknown) => this.set({ error: `Not delivered: ${String(err instanceof Error ? err.message : err)}` }));
  }

  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * A link inside a generated screen was tapped. The phone is offline and the text came from a
   * model: it never navigates away (which would also leave the app mid-demo).
   */
  linkTapped(href: string): void {
    this.showToast(`Link not opened offline: ${href.slice(0, 60)}`);
  }

  private showToast(text: string): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.set({ toast: text });
    this.toastTimer = setTimeout(() => this.set({ toast: null }), FLASH_MS);
  }

  private log(direction: "in" | "out", f: Frame, bytes: number): void {
    const entry: FrameEntry = { id: ++this.ids, direction, type: frameTypeName(f.type), msgId: f.msgId, seq: f.seq, frag: f.frag > 0 || !f.last ? f.frag : null, bytes };
    this.set({ frames: [entry, ...this.snap.frames].slice(0, FRAME_LOG) });
  }

  private chip(seq: number, patch: Partial<Chip> & { state: ChipState }): void {
    const chips = [...this.snap.chips];
    const i = chips.findIndex((c) => c.seq === seq);
    if (i >= 0) chips[i] = { ...chips[i]!, ...patch };
    else chips.push({ seq, name: patch.name ?? `#${seq}`, state: patch.state });
    chips.sort((a, b) => a.seq - b.seq);
    this.set({ chips });
  }

  /** A new message started: the strip and the byte count are for this one now. */
  private begin(msgId: number): void {
    if (this.msgId === msgId) return;
    this.msgId = msgId;
    this.asked.clear();
    this.msgTexts.clear();
    this.msgBase = this.program.base;
    this.msgPatch = false;
    this.set({ chips: [], bytesIn: 0, bytes: null, error: null });
  }

  private wire(link: ReceiverLink, transport: Transport): void {
    transport.onBusyChange((busy) => this.set({ level: busy }));
    link.events.on("frame", (e) => {
      if (e.direction === "in" && e.frame.dir === 1) return; // our own echo
      this.log(e.direction, e.frame, e.bytes);
      if (e.direction === "out") this.set({ bytesOut: this.snap.bytesOut + e.bytes });
      else if (e.ignored === "other-peer") {
        // For another phone in the room (A18): nothing to show, nothing to count.
      } else if (e.ignored) {
        // Heard, but unusable until the laptop's next HELLO: say so instead of counting it.
        this.setStatus({ unsyncedAt: Date.now() });
      } else if (e.frame.dir === 0 && (e.frame.type === FrameType.STMT || e.frame.type === FrameType.END)) {
        // Only a program's own frames start or extend the message on screen. ACK and RPC_RESULT
        // carry the msgId of the phone's own ACTION or call, not a new message.
        this.begin(e.frame.msgId);
        this.set({ bytesIn: this.snap.bytesIn + e.bytes });
      }
    });
    link.events.on("address", (e) => {
      // Another phone had this address: the link picked a new one (A18). Keep it for next time.
      this.identity = { ...this.identity, address: e.address, nonce: link.nonce };
      saveIdentity(this.storage, this.identity);
      this.set({ address: e.address });
    });
    link.events.on("counters", (c) => {
      // Saved before the tap goes on the air, so a reload right after it cannot reuse its id.
      this.identity = { ...this.identity, counters: c };
      saveIdentity(this.storage, this.identity);
    });
    link.events.on("session", (e) => {
      if (this.snap.mismatch) this.set({ mismatch: null });
      if (e.reset) {
        this.program.reset();
        this.msgId = null;
        this.formState = {};
        this.mountState = {};
        this.set({ program: "", streaming: false, chips: [], bytesIn: 0, bytes: null });
        this.setStatus({ receiving: null, waitingFor: null, newSessionAt: Date.now() });
      }
      this.set({ session: e.session });
      this.setStatus({ unsyncedAt: null });
      // Saved at once: after a reload the phone must keep the session, because the laptop does
      // not send HELLO again once it has been answered (SPEC §9, A5).
      this.persist();
    });
    link.events.on("statement", (e) => {
      this.begin(e.msgId);
      this.program.statement(e.msgId, e.seq, e.text, e.patch);
      this.msgTexts.set(e.seq, e.text);
      this.msgPatch ||= e.patch;
      const texts = [...this.msgTexts.entries()].sort(([a], [b]) => a - b).map(([, t]) => t);
      this.set({ bytes: measureMessage(this.msgBase, texts, this.msgPatch) });
      this.chip(e.seq, { name: NAME.exec(e.text)?.[1] ?? `#${e.seq}`, state: "arrived" });
      this.set({ program: this.program.display, streaming: true });
      if (this.asked.delete(e.seq)) this.setStatus({ waitingFor: this.asked.size || null });
    });
    link.events.on("progress", (e) => {
      this.begin(e.msgId);
      this.setStatus({ receiving: { received: e.received, count: e.count } });
    });
    link.events.on("nack", (e) => {
      this.asked = new Set(e.missing);
      for (const seq of e.missing) this.chip(seq, { state: "asked" });
      this.setStatus({ waitingFor: e.missing.length || null });
    });
    link.events.on("complete", (e) => {
      this.program.complete(e.msgId);
      for (const seq of e.missing ?? []) this.chip(seq, { state: "missing" });
      this.asked.clear();
      this.set({ program: this.program.display, streaming: false });
      this.persist();
      this.setStatus({ receiving: null, waitingFor: null, completed: { at: Date.now(), bytes: e.bytes, ms: e.ms, missing: e.missing?.length ?? 0 } });
    });
    link.events.on("verified", (e) => {
      if (!e.ok) this.set({ error: "The screen differs from what the laptop sent; the laptop was told" });
    });
    link.events.on("sending", (e) => {
      const now = Date.now();
      if (e.active) {
        if (this.status.sending === null) this.sendStartedAt = now;
        this.setStatus({ sending: e.bytes });
      } else {
        this.setStatus({ sending: null, ...resumeFlashes(this.status, this.sendStartedAt, now) });
      }
    });
    link.events.on("error", (e) => {
      if (e.source === "local" && (e.code === ErrorCode.LIBRARY_MISMATCH || e.code === ErrorCode.DICTIONARY_MISMATCH)) {
        const what = e.code === ErrorCode.LIBRARY_MISMATCH ? "component library" : "compression dictionary";
        this.set({ mismatch: `The laptop runs a different Cicada build (its ${what} differs from this phone's), so this phone cannot show its screens. Update both to the same version: reload this page while online, or rebuild the laptop.` });
        return;
      }
      this.set({ error: e.source === "remote" ? `Laptop: ${e.text}` : e.text });
    });
  }
}

