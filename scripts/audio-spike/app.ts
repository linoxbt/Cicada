// Audio spike page (SPEC §11 "Dec 12 audio spike"). One page, three modes:
//  Receive   – mic capture → AudioWorklet chunks → ggwave decode (plain and DSS at once) → stats
//  Send      – sweep of protocols × frame sizes (+ 0-255 pair), tagged frames, 150 ms gaps
//  Self-test – encode → decode inside the page, no audio, to prove the bindings on this device
// Only one mode runs at a time: a device either talks or listens.

import type { GgwaveModule } from "ggwave";
import {
  BINARY_FRAME_BYTES,
  BAND_PROTOCOLS,
  PROTOCOLS,
  ReceiverStats,
  bandOf,
  protocolLabel,
  type Band,
  bestSetting,
  buildFrame,
  framesCsv,
  framesOf,
  planSweep,
  sentCsv,
  summaryCsv,
  type Decoder,
  type PlannedSetting,
  type RunLabels,
  type SentFrame,
  type SettingSummary,
  type SpikeProtocol,
} from "./core";
import { createModem, decodeWaveform, liveModems, loadGgwave, type Modem } from "@cicada/transport-audio/modem";
import { CAPTURE_WORKLET_URL } from "@cicada/transport-audio/worklet";

const REQUESTED_SAMPLE_RATE = 48_000;
const BUSY_RMS = 0.02;
const BUSY_CHUNKS = 3;
const IDLE_AFTER_MS = 1_500;
const LABELS_KEY = "cicada-spike-labels";

// ---------------------------------------------------------------------------
// DOM helpers

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing from audio-spike.html`);
  return el as T;
}

function cell(text: string, cls?: string): HTMLTableCellElement {
  const td = document.createElement("td");
  td.textContent = text;
  if (cls) td.className = cls;
  return td;
}

const fmt = (v: number | null, digits = 1) => (v === null ? "–" : v.toFixed(digits));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");

// ---------------------------------------------------------------------------
// Errors are always visible; nothing fails silently.

const banner = $("banner");
function showError(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  banner.textContent = msg;
  banner.classList.add("show");
  console.error(err);
}
window.addEventListener("error", (e) => showError(e.error ?? e.message));
window.addEventListener("unhandledrejection", (e) => showError(e.reason));

// ---------------------------------------------------------------------------
// Environment line

$("env-secure").textContent = window.isSecureContext ? "yes" : "NO (mic blocked: use HTTPS)";
const updateOnline = () => {
  $("env-online").textContent = navigator.onLine ? "online" : "offline";
};
window.addEventListener("online", updateOnline);
window.addEventListener("offline", updateOnline);
updateOnline();

// ---------------------------------------------------------------------------
// Run labels (persisted, so repeated runs at one distance keep their labels)

const lblDevice = $<HTMLInputElement>("lbl-device");
const lblDistance = $<HTMLSelectElement>("lbl-distance");
const lblRoom = $<HTMLSelectElement>("lbl-room");
try {
  const saved = JSON.parse(localStorage.getItem(LABELS_KEY) ?? "null") as Partial<RunLabels> | null;
  lblDevice.value = saved?.device ?? (/Android|iPhone|iPad/i.test(navigator.userAgent) ? "phone" : "laptop");
  if (saved?.distance) lblDistance.value = saved.distance;
  if (saved?.room) lblRoom.value = saved.room;
} catch {
  lblDevice.value = "device";
}
const labels = (): RunLabels => ({ device: lblDevice.value.trim() || "device", distance: lblDistance.value, room: lblRoom.value });
for (const el of [lblDevice, lblDistance, lblRoom]) {
  el.addEventListener("change", () => {
    try {
      localStorage.setItem(LABELS_KEY, JSON.stringify(labels()));
    } catch {
      /* storage may be unavailable; labels still work for this session */
    }
  });
}

// ---------------------------------------------------------------------------
// Audio core: created lazily from the first user gesture (browsers block audio before one).

/** A plain and a DSS modem listening to one band. Both decode every chunk, so the receiver
 *  needs no DSS setting; both also encode. Two bands × two = ggwave's 4-instance limit. */
interface ModemPair {
  plain: Modem;
  dss: Modem;
}

interface AudioCore {
  ctx: AudioContext;
  gg: GgwaveModule;
  pairs: Partial<Record<Band, ModemPair>>;
  workletLoaded: boolean;
}

function pairFor(c: AudioCore, band: Band): ModemPair {
  let p = c.pairs[band];
  if (!p) {
    const opts = { sampleRate: c.ctx.sampleRate, rxProtocols: BAND_PROTOCOLS[band] };
    p = { plain: createModem(c.gg, { ...opts, dss: false }), dss: createModem(c.gg, { ...opts, dss: true }) };
    c.pairs[band] = p;
    $("env-gg").textContent = `ready · chunk ${p.plain.captureChunk} · ${liveModems(c.gg)} instances`;
  }
  return p;
}

const modemFor = (c: AudioCore, protocol: SpikeProtocol, dss: boolean): Modem => {
  const p = pairFor(c, bandOf(protocol));
  return dss ? p.dss : p.plain;
};

let corePromise: Promise<AudioCore> | null = null;

function ensureAudio(): Promise<AudioCore> {
  if (!corePromise) {
    // Created synchronously inside the click handler so it counts as user-activated.
    const ctx = new AudioContext({ sampleRate: REQUESTED_SAMPLE_RATE, latencyHint: "interactive" });
    corePromise = (async () => {
      if (ctx.state === "suspended") await ctx.resume();
      $("env-gg").textContent = "loading…";
      const gg = await loadGgwave();
      $("env-rate").textContent =
        `${ctx.sampleRate} Hz` + (ctx.sampleRate === REQUESTED_SAMPLE_RATE ? "" : ` (asked for ${REQUESTED_SAMPLE_RATE})`);
      const c: AudioCore = { ctx, gg, pairs: {}, workletLoaded: false };
      pairFor(c, "audible");
      return c;
    })().catch((err: unknown) => {
      corePromise = null;
      void ctx.close();
      $("env-gg").textContent = "failed";
      throw err;
    });
  }
  return corePromise;
}

// ---------------------------------------------------------------------------
// Mode handling: tabs and mutual exclusion

type Mode = "idle" | "receiving" | "sending" | "selftest";
let mode: Mode = "idle";

const tabs = { receive: $("tab-receive"), send: $("tab-send"), selftest: $("tab-selftest") } as const;
const panels = { receive: $("panel-receive"), send: $("panel-send"), selftest: $("panel-selftest") } as const;
for (const key of Object.keys(tabs) as (keyof typeof tabs)[]) {
  tabs[key].addEventListener("click", () => {
    for (const k of Object.keys(tabs) as (keyof typeof tabs)[]) {
      tabs[k].setAttribute("aria-selected", String(k === key));
      panels[k].hidden = k !== key;
    }
  });
}

function setMode(next: Mode): void {
  mode = next;
  $<HTMLButtonElement>("rx-start").disabled = next !== "idle";
  $<HTMLButtonElement>("rx-stop").disabled = next !== "receiving";
  $<HTMLButtonElement>("tx-start").disabled = next !== "idle";
  $<HTMLButtonElement>("tx-stop").disabled = next !== "sending";
  $<HTMLButtonElement>("st-run").disabled = next !== "idle";
  rxBand.disabled = next !== "idle";
}

// ---------------------------------------------------------------------------
// Receive

const stats = new ReceiverStats();
const rxBand = $<HTMLSelectElement>("rx-band");
const rxStatus = $("rx-status");
const rxMeter = $("rx-meter");
const rxMeterBar = rxMeter.firstElementChild as HTMLElement;
const rxBody = $<HTMLTableElement>("rx-table").tBodies[0] as HTMLTableSectionElement;

interface RxSession {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  node: AudioWorkletNode;
  sink: GainNode;
  wake: WakeLockSentinel | null;
  t0: number;
  loudChunks: number;
  lastLoudAt: number;
  busy: boolean;
}

let rx: RxSession | null = null;
let core: AudioCore | null = null;

function airtimeFor(protocol: SpikeProtocol, frameBytes: number): number | null {
  return core ? modemFor(core, protocol, false).airtimeMs(protocol, frameBytes) : null;
}

function renderSummary(): void {
  const rows: SettingSummary[] = stats.summary(airtimeFor);
  rxBody.replaceChildren(
    ...rows.map((r) => {
      const tr = document.createElement("tr");
      tr.dataset.testid = "rx-row";
      tr.dataset.setting = `${r.runId}:${r.settingId}`;
      tr.dataset.expected = String(r.expected);
      tr.dataset.crcPass = String(r.crcPass);
      tr.dataset.exact = String(r.exact);
      const good = r.successRate >= 0.95;
      tr.append(
        cell(`${r.runId}:${r.settingId}${r.kind === "binary" ? " 0-255" : ""}`),
        cell(protocolLabel(r.protocol)),
        cell(r.dss ? "on" : "off"),
        cell(String(r.frameBytes)),
        cell(String(r.volume)),
        cell(`${r.crcPass} / ${r.expected}`),
        cell(`${(r.successRate * 100).toFixed(0)}%`, good ? "good" : "bad"),
        cell(String(r.exact), r.exact === r.crcPass ? "" : "bad"),
        cell(fmt(r.airtimeMs, 0)),
        cell(fmt(r.effectiveBytesPerSec)),
        cell(fmt(r.observedMsPerFrame, 0)),
      );
      return tr;
    }),
  );
  const best = bestSetting(rows);
  $("rx-best").textContent = best
    ? `Best at ≥95%: ${protocolLabel(best.protocol)}, ${best.frameBytes} B, DSS ${best.dss ? "on" : "off"}, vol ${best.volume} → ${fmt(best.effectiveBytesPerSec)} B/s effective`
    : rows.length
      ? "No setting at ≥95% success yet."
      : "";
  // Shadows (scrambled copies from the decoder in the other DSS mode) are expected and only
  // counted; rejections with no valid sibling are real corruption and listed per decoder.
  const parts: string[] = [];
  for (const [decoder, counts] of Object.entries(stats.rejectedCounts)) {
    const listed = Object.entries(counts).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`);
    if (listed.length) parts.push(`${decoder === "dss" ? "DSS" : "plain"} decoder: ${listed.join(", ")}`);
  }
  $("rx-rejected").textContent = parts.length ? `Corrupted decodes · ${parts.join(" · ")}` : "";
  $("rx-shadows").textContent = stats.shadowCount
    ? `${stats.shadowCount} scrambled copies from the decoder in the other DSS mode (expected, ignored).`
    : "";
  const hasData = stats.frameLog.length > 0;
  $<HTMLButtonElement>("rx-csv-summary").disabled = !hasData;
  $<HTMLButtonElement>("rx-csv-frames").disabled = !hasData;
}

async function requestWakeLock(): Promise<WakeLockSentinel | null> {
  try {
    return (await navigator.wakeLock?.request("screen")) ?? null;
  } catch {
    return null; // not fatal: the user can keep the screen on by hand
  }
}

document.addEventListener("visibilitychange", () => {
  // The browser drops the wake lock when the page is hidden; take it again on return.
  if (rx && document.visibilityState === "visible") {
    void requestWakeLock().then((w) => {
      if (rx) rx.wake = w;
    });
  }
});

function onChunk(session: RxSession, pair: ModemPair, samples: Float32Array, rms: number): void {
  const now = performance.now();
  rxMeterBar.style.width = `${Math.min(100, Math.sqrt(rms) * 220)}%`;
  if (rms > BUSY_RMS) {
    session.loudChunks++;
    session.lastLoudAt = now;
  } else {
    session.loudChunks = 0;
  }
  const busy = session.loudChunks >= BUSY_CHUNKS || (session.busy && now - session.lastLoudAt < IDLE_AFTER_MS);
  if (busy !== session.busy) {
    session.busy = busy;
    rxMeter.classList.toggle("busy", busy);
  }

  // Both decoders see every chunk; record what completed together so a valid frame from one
  // explains the scrambled copy from the other.
  const decodes: { decoder: Decoder; bytes: Uint8Array }[] = [];
  const plainBytes = pair.plain.decode(samples);
  if (plainBytes) decodes.push({ decoder: "plain", bytes: plainBytes });
  const dssBytes = pair.dss.decode(samples);
  if (dssBytes) decodes.push({ decoder: "dss", bytes: dssBytes });
  if (decodes.length === 0) return;
  const recorded = stats.recordChunk(decodes, now - session.t0);
  const f = recorded.find((r) => r.result === "ok") ?? recorded[0];
  if (f) {
    if (f.header) {
      const h = f.header;
      rxStatus.textContent =
        `Frame ${h.index + 1}/${h.count} · ${protocolLabel(h.protocol)} ${f.frameBytes} B` +
        `${h.dss ? " DSS" : ""} · ${f.duplicate ? "duplicate" : f.exact ? "exact" : "CRC ok, payload differs"}`;
      rxStatus.className = "status live";
    } else {
      rxStatus.textContent = `Corrupted decode (${f.result}, ${f.frameBytes} B, ${f.decoder} decoder)`;
      rxStatus.className = "status wait";
    }
  }
  renderSummary();
}

async function startListening(): Promise<void> {
  setMode("receiving");
  rxStatus.textContent = "Starting…";
  rxStatus.className = "status";
  try {
    const c = await ensureAudio();
    core = c;
    const band = rxBand.value === "ultrasound" ? "ultrasound" : "audible";
    const pair = pairFor(c, band);
    if (!c.workletLoaded) {
      await c.ctx.audioWorklet.addModule(CAPTURE_WORKLET_URL);
      c.workletLoaded = true;
    }
    // Browser voice processing destroys the tones: all three flags off (SPEC §11, mandatory).
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    const source = c.ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(c.ctx, "cicada-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: "explicit",
      processorOptions: { chunk: pair.plain.captureChunk },
    });
    // A silent path to the destination keeps the graph pulling the worklet on every browser.
    const sink = c.ctx.createGain();
    sink.gain.value = 0;
    source.connect(node).connect(sink).connect(c.ctx.destination);
    const session: RxSession = {
      stream, source, node, sink, wake: await requestWakeLock(), t0: performance.now(), loudChunks: 0, lastLoudAt: 0, busy: false,
    };
    node.port.onmessage = (e: MessageEvent<{ samples: Float32Array; rms: number }>) => {
      if (rx === session) onChunk(session, pair, e.data.samples, e.data.rms);
    };
    rx = session;
    const track = stream.getAudioTracks()[0];
    const s = track?.getSettings();
    rxStatus.textContent = `Listening (${band}) · ${track?.label || "microphone"}${s?.sampleRate ? ` · ${s.sampleRate} Hz` : ""}`;
    rxStatus.className = "status live";
  } catch (err) {
    stopListening();
    showError(err);
  }
}

function stopListening(): void {
  const s = rx;
  rx = null;
  if (s) {
    s.node.port.onmessage = null;
    s.source.disconnect();
    s.node.disconnect();
    s.sink.disconnect();
    for (const t of s.stream.getTracks()) t.stop();
    void s.wake?.release().catch(() => {});
  }
  rxMeterBar.style.width = "0%";
  rxMeter.classList.remove("busy");
  if (mode === "receiving") {
    rxStatus.textContent = "Stopped";
    rxStatus.className = "status";
    setMode("idle");
  }
}

$("rx-start").addEventListener("click", () => void startListening());
$("rx-stop").addEventListener("click", stopListening);
$("rx-reset").addEventListener("click", () => {
  stats.reset();
  renderSummary();
  if (mode !== "receiving") rxStatus.textContent = "Idle";
});
$("rx-csv-summary").addEventListener("click", () => {
  download(`cicada-spike-summary-${labels().device}-${stamp()}.csv`, summaryCsv(labels(), stats.summary(airtimeFor)));
});
$("rx-csv-frames").addEventListener("click", () => {
  download(`cicada-spike-frames-${labels().device}-${stamp()}.csv`, framesCsv(labels(), stats.frameLog));
});

// ---------------------------------------------------------------------------
// Send

const txStatus = $("tx-status");
const txLog = $("tx-log");
const sent: SentFrame[] = [];
let txAbort: AbortController | null = null;
let currentSource: AudioBufferSourceNode | null = null;

function readInt(id: string, min: number, max: number): number {
  const v = Number($<HTMLInputElement>(id).value);
  if (!Number.isInteger(v) || v < min || v > max) throw new RangeError(`${id.replace("tx-", "")} must be an integer in ${min}..${max}`);
  return v;
}

function checkedValues(name: string): string[] {
  return [...document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`)].map((i) => i.value);
}

interface SweepConfig {
  plan: PlannedSetting[];
  runId: number;
  pauseMs: number;
}

function readSweep(): SweepConfig {
  const runId = crypto.getRandomValues(new Uint8Array(1))[0] as number;
  const plan = planSweep({
    runId,
    protocols: checkedValues("tx-protocol").filter((p): p is SpikeProtocol => (PROTOCOLS as readonly string[]).includes(p)),
    dss: $<HTMLInputElement>("tx-dss").checked,
    frameSizes: checkedValues("tx-size").map(Number),
    volume: readInt("tx-volume", 1, 50),
    framesPerSetting: readInt("tx-frames", 1, 255),
    gapMs: readInt("tx-gap", 0, 2550),
    includeBinary: $<HTMLInputElement>("tx-binary").checked,
  });
  return { plan, runId, pauseMs: readInt("tx-pause", 0, 10_000) };
}

function logLine(text: string): void {
  txLog.textContent = `${text}\n${txLog.textContent ?? ""}`.split("\n").slice(0, 200).join("\n");
}

function play(ctx: AudioContext, samples: Float32Array<ArrayBuffer>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    buffer.copyToChannel(samples, 0);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    const done = () => {
      signal.removeEventListener("abort", stop);
      src.disconnect();
      if (currentSource === src) currentSource = null;
      resolve();
    };
    const stop = () => {
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
    };
    src.onended = done;
    signal.addEventListener("abort", stop, { once: true });
    currentSource = src;
    src.start();
  });
}

function estimateMs(c: AudioCore, cfg: SweepConfig): number {
  return cfg.plan.reduce((t, s) => t + s.count * (modemFor(c, s.protocol, false).airtimeMs(s.protocol, s.frameBytes) + s.gapMs), 0) + cfg.pauseMs * Math.max(0, cfg.plan.length - 1);
}

const fmtDuration = (ms: number) => `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;

async function startSweep(): Promise<void> {
  let cfg: SweepConfig;
  try {
    cfg = readSweep();
  } catch (err) {
    showError(err);
    return;
  }
  setMode("sending");
  const abort = new AbortController();
  txAbort = abort;
  try {
    const c = await ensureAudio();
    core = c;
    const total = cfg.plan.reduce((n, s) => n + s.count, 0);
    $("tx-estimate").textContent = `Run ${cfg.runId}: ${cfg.plan.length} settings, ${total} frames, about ${fmtDuration(estimateMs(c, cfg))}.`;
    $<HTMLButtonElement>("tx-csv").disabled = false;
    const t0 = performance.now();
    let n = 0;
    for (const [i, s] of cfg.plan.entries()) {
      const modem = modemFor(c, s.protocol, s.dss);
      const airtimeMs = modem.airtimeMs(s.protocol, s.frameBytes);
      for (const [index, frame] of framesOf(cfg.runId, s).entries()) {
        if (abort.signal.aborted) return;
        txStatus.textContent =
          `Setting ${i + 1}/${cfg.plan.length} · ${protocolLabel(s.protocol)} ${s.kind === "binary" ? "0-255 pair" : `${s.frameBytes} B`}` +
          `${s.dss ? " DSS" : ""} · frame ${index + 1}/${s.count} · ${++n}/${total}`;
        txStatus.className = "status live";
        const tMs = performance.now() - t0;
        await play(c.ctx, modem.encode(frame, s.protocol, s.volume), abort.signal);
        if (abort.signal.aborted) return;
        sent.push({ tMs, runId: cfg.runId, settingId: s.settingId, index, protocol: s.protocol, dss: s.dss, kind: s.kind, frameBytes: s.frameBytes, volume: s.volume, airtimeMs });
        logLine(`${(tMs / 1000).toFixed(1)}s  #${cfg.runId}:${s.settingId}.${index}  ${protocolLabel(s.protocol)} ${s.frameBytes} B${s.dss ? " DSS" : ""}  air ${airtimeMs.toFixed(0)} ms`);
        await sleep(s.gapMs);
      }
      if (i < cfg.plan.length - 1) await sleep(cfg.pauseMs);
    }
    txStatus.textContent = `Done: run ${cfg.runId}, ${total} frames in ${fmtDuration(performance.now() - t0)}`;
    txStatus.className = "status";
  } catch (err) {
    showError(err);
  } finally {
    if (txAbort === abort) txAbort = null;
    if (abort.signal.aborted) {
      txStatus.textContent = "Stopped";
      txStatus.className = "status wait";
    }
    setMode("idle");
  }
}

$("tx-start").addEventListener("click", () => void startSweep());
$("tx-stop").addEventListener("click", () => {
  txAbort?.abort();
  currentSource?.stop();
});
$("tx-csv").addEventListener("click", () => download(`cicada-spike-sent-${labels().device}-${stamp()}.csv`, sentCsv(labels().device, sent)));

// ---------------------------------------------------------------------------
// Self-test (no audio): every protocol × DSS × size through encode → decode in this page

const stBody = $<HTMLTableElement>("st-table").tBodies[0] as HTMLTableSectionElement;

async function runSelfTest(): Promise<void> {
  setMode("selftest");
  const status = $("st-status");
  stBody.replaceChildren();
  try {
    const c = await ensureAudio();
    core = c;
    let ok = 0;
    let total = 0;
    let wrong = 0;
    const runId = 200;
    for (const dss of [false, true]) {
      for (const protocol of PROTOCOLS) {
        const m = modemFor(c, protocol, dss);
        for (const size of [20, 60, 120, BINARY_FRAME_BYTES]) {
          const binary = size === BINARY_FRAME_BYTES;
          const frame = buildFrame(
            { runId, settingId: size, index: 0, count: binary ? 2 : 1, protocol, dss, kind: binary ? "binary" : "random", volume: 25, gapMs: 150 },
            size,
          );
          status.textContent = `Testing ${protocolLabel(protocol)} ${size} B${dss ? " DSS" : ""}…`;
          await sleep(0); // let the status paint
          const got = decodeWaveform(m, m.encode(frame, protocol, 25));
          const exact = got.length === 1 && got[0]!.length === frame.length && got[0]!.every((b, i) => b === frame[i]);
          const result = exact ? "exact" : got.length === 0 ? "not decoded" : "WRONG BYTES";
          total++;
          if (exact) ok++;
          if (got.length > 0 && !exact) wrong++;
          const tr = document.createElement("tr");
          tr.dataset.testid = "st-row";
          tr.dataset.result = result;
          tr.append(
            cell(protocolLabel(protocol)),
            cell(dss ? "on" : "off"),
            cell(binary ? `${size} (0-255)` : String(size)),
            cell(result, exact ? "good" : "bad"),
            cell(m.airtimeMs(protocol, size).toFixed(0)),
          );
          stBody.append(tr);
        }
      }
    }
    status.textContent = `${ok}/${total} decoded exactly${wrong ? `, ${wrong} WRONG (bindings broken on this device)` : ""} at ${c.ctx.sampleRate} Hz.` +
      (ok < total && wrong === 0 ? " A few large frames can fail without air (see BENCHMARKS.md); small frames must all pass." : "");
    status.dataset.ok = String(ok);
    status.dataset.total = String(total);
    status.dataset.wrong = String(wrong);
  } catch (err) {
    status.textContent = "Self-test failed to run";
    showError(err);
  } finally {
    setMode("idle");
  }
}

$("st-run").addEventListener("click", () => void runSelfTest());

setMode("idle");
renderSummary();
