import { library } from "@cicada/library";
import qrcode from "qrcode-generator";
import { Isolines } from "@cicada/look";
import { Renderer } from "@openuidev/react-lang";
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Chip, SenderConsole, Snapshot, TransportKind } from "./console";

const fmt = (n: number) => n.toLocaleString("en-US");

/** True while the laptop is putting a statement on the air. */
const transmitting = (s: Snapshot) => s.chips.some((c) => c.state === "sending") || (s.audio?.busy ?? false);

export function App({ model }: { model: SenderConsole }) {
  const s = useSyncExternalStore(model.subscribe, model.snapshot);
  const level = transmitting(s) ? 1 : Math.min(0.6, (s.audio?.level ?? 0) * 0.5);
  return (
    <div className="console">
      <div className="backdrop" aria-hidden>
        <Isolines level={level} source={{ x: 0.5, y: 0.42 }} intensity={0.55} levels={10} cell={14} />
      </div>
      <TopBar s={s} model={model} />
      <section className="col left" aria-label="Compose">
        <h2 className="label" id="h-prompt">
          <span className="n">01</span> Prompt
        </h2>
        <Prompt s={s} model={model} />
        <h2 className="label">
          <span className="n">02</span> Turns
        </h2>
        <TurnLog s={s} />
        <div className="row foot">
          <button className="btn" onClick={() => void model.reset()}>
            Reset
          </button>
          <span className="label">{s.health ? (s.health.replay ? "Replay mode (DEMO_REPLAY=1)" : `Model ${s.health.model}`) : ""}</span>
        </div>
      </section>
      <section className="col middle" aria-label="Mirror panel">
        <h2 className="label" id="h-mirror">
          <span className="n">03</span> Mirror · what the phone gets
        </h2>
        <div className="device">
          <div className="device-bar">
            <span className={`dot ${transmitting(s) ? "on" : ""}`} />
            <span className="label">{transmitting(s) ? "Hearing the laptop" : s.mirror ? "Screen" : "Idle"}</span>
          </div>
          <Mirror s={s} model={model} />
        </div>
        <Strip chips={s.chips} />
      </section>
      <section className="col right" aria-label="On the air panel">
        <h2 className="label" id="h-air">
          <span className="n">04</span> On the air
        </h2>
        <Hud s={s} />
        <h2 className="label">
          <span className="n">05</span> Phones
        </h2>
        <Roster s={s} model={model} />
        <h2 className="label">
          <span className="n">06</span> Frames
        </h2>
        <FrameLog s={s} />
        <div className="row">
          <button className="btn" onClick={() => model.dropNext(2)}>
            Drop next 2 frames
          </button>
          <CopyLog s={s} />
        </div>
        <LoseStatement s={s} model={model} />
      </section>
      <Coordinates s={s} />
    </div>
  );
}

/** A18: every phone heard in this session, and a roll call for ones that started late. */
function Roster({ s, model }: { s: Snapshot; model: SenderConsole }) {
  return (
    <>
      {s.nearby && <Nearby n={s.nearby} />}
    <div className="roster" data-testid="roster">
      {s.phones.length === 0 && <span className="label">No phone has answered yet</span>}
      {s.phones.map((p) => (
        <span key={p.address} className={`phone-tag ${p.state}`} title={`${p.acked} messages confirmed${p.current ? ", has the room's screen" : ""}`}>
          <span className={`dot ${p.state === "ok" ? "on" : ""}`} /> Phone {p.address}
          {p.state === "away" ? " · away" : p.current ? "" : " · behind"}
        </span>
      ))}
      <span className="spacer" />
      <button className="btn" onClick={() => model.findPhones()} disabled={!s.health || s.blocked}>
        Find phones
      </button>
    </div>
    </>
  );
}

/** A18: how phones join the nearby link: scan the code (Wi-Fi), or pick "Cicada" (Bluetooth). */
function Nearby({ n }: { n: NonNullable<Snapshot["nearby"]> }) {
  const url = n.joinUrls[0];
  const bt = n.bluetooth === "on" ? "on, advertising as Cicada" : n.bluetooth === "off" ? "adapter off" : n.bluetooth === "unavailable" ? "unavailable (see the server log)" : "not started (CICADA_BLE=1)";
  return (
    <div className="nearby" data-testid="nearby">
      {url ? <QrCode text={url} /> : <div className="qr empty label">No LAN address</div>}
      <div className="nearby-body">
        <div className="label">
          <span className={`dot ${n.socket === "open" ? "on" : ""}`} /> Hub {n.socket}
        </div>
        <p>
          <strong>Wi-Fi.</strong> On the same network, or the laptop's hotspot, phones scan the code or open:
        </p>
        {n.joinUrls.length > 0 ? (
          n.joinUrls.map((u) => (
            <code key={u} className="join-url" data-testid="join-url">
              {u}
            </code>
          ))
        ) : (
          <p className="warn">The laptop has no LAN address: join a Wi-Fi network or start a hotspot.</p>
        )}
        <p>
          <strong>Bluetooth.</strong> {bt}. Phones tap <em>Use Bluetooth instead</em> and pick Cicada.
        </p>
        <p className="label">
          Connected: {n.connected.wifi} Wi-Fi · {n.connected.bluetooth} Bluetooth
        </p>
      </div>
    </div>
  );
}

/** A QR code drawn as one SVG path from the encoder's modules (no innerHTML). */
function QrCode({ text }: { text: string }) {
  const { d, size } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    let path = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) path += `M${c + 2} ${r + 2}h1v1h-1z`;
    return { d: path, size: n + 4 };
  }, [text]);
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`QR code for ${text}`} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#f4f7f8" />
      <path d={d} fill="#05080c" />
    </svg>
  );
}

/** The strip along the bottom: what both ends must agree on, like a map's coordinates. */
function Coordinates({ s }: { s: Snapshot }) {
  const h = s.health;
  return (
    <footer className="coords label">
      <span>Library {h ? h.libraryHash.slice(0, 8) : "–"}</span>
      <span>Dictionary {h ? `${h.dictId} · ${h.dictHash.slice(0, 8)}` : "–"}</span>
      <span>{h ? `${h.link.frameMax} B frames` : ""}</span>
      <span className="spacer" />
      <span>{s.message ? `Message ${s.message.msgId} · ${s.message.mode}` : "No message yet"}</span>
    </footer>
  );
}

function TopBar({ s, model }: { s: Snapshot; model: SenderConsole }) {
  const i = s.impairment;
  const slider = (key: keyof typeof i, label: string) => (
    <label className="slider label">
      {label} {Math.round(i[key] * 100)}%
      <input
        type="range"
        min={0}
        max={0.8}
        step={0.05}
        value={i[key]}
        aria-label={label}
        onChange={(e) => model.setImpairment({ ...i, [key]: Number(e.target.value) })}
      />
    </label>
  );
  return (
    <header className="top">
      <div className="brand-row">
        <span className="wordmark">Cicada</span>
        <span className="label fig">
          {s.transport === "nearby" ? "Fig. 01 — Interfaces over Wi-Fi and Bluetooth" : "Fig. 01 — Interfaces over sound"}
          {s.health && s.transport !== "nearby" && (
            <span className="linkcfg" title="Sound settings from .env">
              {" "}· {s.health.link.protocol} · DSS {s.health.link.dss ? "on" : "off"} · vol {s.health.link.volume} · {s.health.link.frameMax} B frames
            </span>
          )}
        </span>
        <span className={`pill ${s.blocked ? "bad" : s.synced ? "live" : ""}`} role="status" aria-live="polite">
          <span className={`dot ${s.synced && !s.blocked ? "on" : ""}`} />
          {s.blocked ? "Version mismatch" : !s.synced ? "Waiting for phone" : s.phones.length > 1 ? `${s.phones.filter((p) => p.state === "ok").length} phones in sync` : "Phone in sync"}
        </span>
      </div>
      <div className="controls">
      <label className="label">
        Transport{" "}
        <select aria-label="Transport" value={s.transport} onChange={(e) => void model.setTransport(e.target.value as TransportKind)}>
          <option value="audio">sound (speaker, mic)</option>
          <option value="loopback">loopback (this page)</option>
          <option value="broadcast">broadcast (other tab)</option>
          <option value="nearby">nearby (Wi-Fi + Bluetooth)</option>
        </select>
      </label>
      {slider("loss", "Loss")}
      {s.transport !== "audio" && slider("reorder", "Reorder")}
      {s.transport !== "audio" && slider("duplicate", "Duplicate")}
      <span className="spacer" />
      {s.audio && (
        <span className="label" data-testid="mic">
          <span className={`dot ${s.audio.busy ? "on" : ""}`} style={s.audio.busy ? undefined : { opacity: 0.25 + 0.75 * Math.min(1, s.audio.level) }} /> mic {s.audio.mic}
          {s.audio.sampleRate ? ` · ${s.audio.sampleRate / 1000} kHz` : ""}
          {s.audio.processing.length > 0 && <span className="warn" title="The browser kept voice processing on; decodes may fail"> · voice processing on</span>}
        </span>
      )}
      </div>
    </header>
  );
}

function Prompt({ s, model }: { s: Snapshot; model: SenderConsole }) {
  const [text, setText] = useState("I'm a flood relief volunteer in Ward 4. Register a household.");
  return (
    <form
      className="prompt"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) void model.sendPrompt(text.trim());
      }}
    >
      <textarea aria-label="Prompt" value={text} onChange={(e) => setText(e.target.value)} rows={3} />
      <button className="btn primary" type="submit" disabled={s.busy || !s.health?.ok || s.blocked}>
        {s.busy ? "Sending…" : "Send"}
      </button>
      {s.healthError && <p className="error" role="alert">{s.healthError}</p>}
      {s.error && <p className="error" role="alert">{s.error}</p>}
    </form>
  );
}

function TurnLog({ s }: { s: Snapshot }) {
  return (
    <ol className="turns" aria-label="Turn log" aria-live="polite" aria-relevant="additions">
      {s.turns.map((t) => (
        <li key={t.id} className={t.direction}>
          {t.text && <div>{t.text}</div>}
          {t.detail && <div className="muted mono">{t.detail}</div>}
        </li>
      ))}
    </ol>
  );
}

function Mirror({ s, model }: { s: Snapshot; model: SenderConsole }) {
  const tools = useMemo(() => model.phoneTools(), [model, s.transport, s.health]);
  const defaults = useRef<Record<string, unknown>>({});
  return (
    <div className="mirror" data-testid="mirror">
      {s.mirror ? (
        <Renderer
          library={library}
          response={s.mirror}
          isStreaming={s.mirrorStreaming}
          toolProvider={tools}
          onParseResult={(r) => {
            if (r) defaults.current = r.stateDeclarations;
          }}
          onAction={(e) => {
            // Only the loopback mirror is a phone; in broadcast mode the phone is the other tab.
            if (s.transport === "loopback") model.phoneAction(e, defaults.current);
          }}
        />
      ) : (
        <p className="empty label">Nothing sent yet</p>
      )}
    </div>
  );
}

function Strip({ chips }: { chips: Chip[] }) {
  return (
    <ul className="strip" aria-label="Statement strip">
      {chips.map((c) => (
        <li key={c.key} className={`chip ${c.state}`} title={c.note ?? c.state}>
          {c.name}
          <span className="state">{c.state}</span>
        </li>
      ))}
    </ul>
  );
}

function Hud({ s }: { s: Snapshot }) {
  const m = s.message;
  const elapsed = m?.startedAt != null ? ((m.doneAt ?? s.now) - m.startedAt) / 1000 : null;
  const rate = m && elapsed && elapsed > 0 ? m.codecBytes / elapsed : null;
  const row = (label: string, value: string, id?: string) => (
    <div className="hud-row" data-testid={id ? `hud-${id}` : undefined}>
      <span>{label}</span>
      <span className="mono">{value}</span>
    </div>
  );
  const readout = (value: string, unit: string, label: string) => (
    <div className="readout">
      <div className="value">
        {value}
        <span className="unit">{unit}</span>
      </div>
      <div className="label">{label}</div>
    </div>
  );
  return (
    <div className="hud" data-testid="hud">
      <div className="readouts">
        {readout(m ? fmt(m.airBytes) : "–", "B", "On the air")}
        {readout(elapsed !== null ? elapsed.toFixed(1) : "–", "s", "Elapsed")}
        {readout(rate !== null ? rate.toFixed(1) : "–", "B/s", "Rate")}
      </div>
      {row("This message on air", m ? `${fmt(m.airBytes)} B${elapsed !== null ? ` · ${elapsed.toFixed(1)} s` : ""}` : "–")}
      {row("Statements", m ? `${m.statements} (${m.mode})` : "–")}
      {row("OpenUI raw", m ? `${fmt(m.rawBytes)} B` : "–", "raw")}
      {row("OpenUI codec A", m ? `${fmt(m.codecBytes)} B` : "–", "codec")}
      {row(m?.mode === "patch" ? "JSON raw (whole screen)" : "JSON raw", m ? `${fmt(m.jsonRaw)} B` : "–", "json")}
      {row(m?.mode === "patch" ? "JSON deflated (whole screen)" : "JSON deflated", m ? `${fmt(m.jsonDeflated)} B` : "–", "json-deflated")}
      {row("Effective rate", rate !== null ? `${rate.toFixed(1)} B/s` : "–")}
      {row("Phone sent", `${fmt(s.phoneBytes)} B total`, "phone")}
    </div>
  );
}

/** The over-the-air checklist (docs/GATE_C.md) asks for this: the laptop's view of the run. */
function CopyLog({ s }: { s: Snapshot }) {
  const [copied, setCopied] = useState(false);
  const log = () =>
    JSON.stringify(
      { at: new Date().toISOString(), transport: s.transport, link: s.health?.link ?? null, audio: s.audio, synced: s.synced, message: s.message, phoneBytes: s.phoneBytes, chips: s.chips, frames: s.frames, error: s.error },
      null,
      1,
    );
  return (
    <button className="btn" onClick={() => void navigator.clipboard.writeText(log()).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }, () => setCopied(false))}>
      {copied ? "Copied" : "Copy log"}
    </button>
  );
}

function FrameLog({ s }: { s: Snapshot }) {
  return (
    <ol className="frames mono" aria-label="Frame log">
      {s.frames.slice(0, 40).map((f) => (
        <li key={f.id} className={f.side}>
          {f.side === "laptop" ? (f.direction === "out" ? "→" : "←") : "⇠"} {f.type} m{f.msgId} s{f.seq}{f.frag !== null ? `.${f.frag}` : ""} {f.bytes} B
        </li>
      ))}
    </ol>
  );
}

/** Rehearses the demo's dropout (docs/DEMO.md) without covering the phone's microphone. */
function LoseStatement({ s, model }: { s: Snapshot; model: SenderConsole }) {
  const [name, setName] = useState("fCh");
  return (
    <form
      className="row"
      onSubmit={(e) => {
        e.preventDefault();
        model.loseStatement(s.loseArmed ? null : name);
      }}
    >
      <label className="label">
        Lose statement{" "}
        <input className="mono" aria-label="Statement to lose" value={name} onChange={(e) => setName(e.target.value)} size={6} disabled={s.loseArmed !== null} />
      </label>
      <button className="btn" type="submit">
        {s.loseArmed ? `Armed: ${s.loseArmed} (disarm)` : "Arm"}
      </button>
    </form>
  );
}
