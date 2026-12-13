import { library } from "@cicada/library";
import { Renderer } from "@openuidev/react-lang";
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Chip, SenderConsole, Snapshot, TransportKind } from "./console";

const fmt = (n: number) => n.toLocaleString("en-US");

export function App({ model }: { model: SenderConsole }) {
  const s = useSyncExternalStore(model.subscribe, model.snapshot);
  return (
    <div className="console">
      <TopBar s={s} model={model} />
      <section className="col left">
        <Prompt s={s} model={model} />
        <TurnLog s={s} />
        <div className="row">
          <button onClick={() => void model.reset()} disabled={s.busy}>
            Reset
          </button>
          <span className="muted">{s.health ? (s.health.replay ? "Replay mode (DEMO_REPLAY=1)" : `Model ${s.health.model}`) : ""}</span>
        </div>
      </section>
      <section className="col middle">
        <h2>Mirror · what the phone gets</h2>
        <Mirror s={s} model={model} />
        <Strip chips={s.chips} />
      </section>
      <section className="col right">
        <h2>HUD</h2>
        <Hud s={s} />
        <h2>Frames</h2>
        <FrameLog s={s} />
        <div className="row">
          <button onClick={() => model.dropNext(2)}>Drop next 2 frames</button>
          <CopyLog s={s} />
        </div>
        <LoseStatement s={s} model={model} />
      </section>
    </div>
  );
}

function TopBar({ s, model }: { s: Snapshot; model: SenderConsole }) {
  const i = s.impairment;
  const slider = (key: keyof typeof i, label: string) => (
    <label className="slider">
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
      <span className="wordmark">Cicada</span>
      <span className="muted">sender</span>
      <span className={`pill ${s.synced ? "live" : ""}`}>{s.blocked ? "Version mismatch" : s.synced ? "Phone in sync" : "Waiting for phone"}</span>
      <span className="spacer" />
      <label>
        Transport{" "}
        <select aria-label="Transport" value={s.transport} onChange={(e) => void model.setTransport(e.target.value as TransportKind)}>
          <option value="audio">sound (speaker, mic)</option>
          <option value="loopback">loopback (this page)</option>
          <option value="broadcast">broadcast (other tab)</option>
        </select>
      </label>
      {slider("loss", "Loss")}
      {s.transport !== "audio" && slider("reorder", "Reorder")}
      {s.transport !== "audio" && slider("duplicate", "Duplicate")}
      {s.audio && (
        <span className="muted mono" data-testid="mic">
          <span className={`dot ${s.audio.busy ? "on" : ""}`} style={s.audio.busy ? undefined : { opacity: 0.25 + 0.75 * Math.min(1, s.audio.level) }} /> mic {s.audio.mic}
          {s.audio.sampleRate ? ` · ${s.audio.sampleRate / 1000} kHz` : ""}
          {s.audio.processing.length > 0 && <span className="warn" title="The browser kept voice processing on; decodes may fail"> · voice processing on</span>}
        </span>
      )}
      {s.health && (
        <span className="muted mono linkcfg" title="Sound settings from .env">
          {s.health.link.protocol} · DSS {s.health.link.dss ? "on" : "off"} · vol {s.health.link.volume} · {s.health.link.frameMax} B frames
        </span>
      )}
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
      <button type="submit" disabled={s.busy || !s.health?.ok || s.blocked}>
        {s.busy ? "Sending…" : "Send"}
      </button>
      {s.healthError && <p className="error">{s.healthError}</p>}
      {s.error && <p className="error">{s.error}</p>}
    </form>
  );
}

function TurnLog({ s }: { s: Snapshot }) {
  return (
    <ol className="turns" aria-label="Turn log">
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
        <p className="muted">Nothing sent yet.</p>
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
  return (
    <div className="hud" data-testid="hud">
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
    <button onClick={() => void navigator.clipboard.writeText(log()).then(() => setCopied(true), () => setCopied(false))}>{copied ? "Copied" : "Copy log"}</button>
  );
}

function FrameLog({ s }: { s: Snapshot }) {
  return (
    <ol className="frames mono" aria-label="Frame log">
      {s.frames.slice(0, 40).map((f) => (
        <li key={f.id} className={f.side}>
          {f.side === "laptop" ? (f.direction === "out" ? "→" : "←") : "⇠"} {f.type} m{f.msgId} s{f.seq} {f.bytes} B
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
      <label className="muted">
        Lose statement{" "}
        <input className="mono" aria-label="Statement to lose" value={name} onChange={(e) => setName(e.target.value)} size={6} disabled={s.loseArmed !== null} />
      </label>
      <button type="submit">{s.loseArmed ? `Armed: ${s.loseArmed} (disarm)` : "Arm"}</button>
    </form>
  );
}
