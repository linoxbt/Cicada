import { library } from "@cicada/library";
import { Isolines } from "@cicada/look";
import { Renderer } from "@openuidev/react-lang";
import { useRef, useState, useSyncExternalStore } from "react";
import type { Phone, Snapshot } from "./phone";

export function App({ phone }: { phone: Phone }) {
  const s = useSyncExternalStore(phone.subscribe, phone.snapshot);
  const defaults = useRef<Record<string, unknown>>({});
  // The contours answer the air: full while frames arrive, the mic level while listening.
  const level = s.level ? 1 : s.mic === "on" ? Math.min(1, s.micLevel) * 0.6 : 0;
  return (
    <div className={`phone ${s.level ? "hearing" : ""}`}>
      <header className="bar" aria-live="polite">
        <div className="bar-row">
          <span
            className={`dot ${s.level ? "on" : ""}`}
            style={s.mic === "on" && !s.level ? { opacity: 0.25 + 0.75 * Math.min(1, s.micLevel) } : undefined}
            aria-hidden
            data-testid="mic-dot"
          />
          <span key={s.status.text} className={`status ${s.status.tone}`} data-testid="status">
            {s.status.text}
          </span>
          <span className="spacer" />
          <span className="label" data-testid="address" title="This phone's address in the room">
            Phone {s.address}
          </span>
          {!s.online && <span className="badge">Offline</span>}
        </div>
        <div className="sub label" data-testid="bytes">
          {s.bytesIn > 0 ? `${s.bytesIn} B received${s.bytes?.jsonRaw ? ` · as JSON ${s.bytes.jsonRaw} B` : ""}` : " "}
        </div>
      </header>
      {s.mic === "on" && s.audio && s.audio.processing.length > 0 && (
        <div className="listen-bar warn" role="alert" data-testid="voice-processing">
          This browser kept voice processing on ({s.audio.processing.join(", ")}), which can stop sound from decoding. Try Chrome, and use the phone's own speaker and mic.
        </div>
      )}
      {s.mismatch && (
        <div className="listen-bar warn" role="alert" data-testid="mismatch">
          {s.mismatch}
        </div>
      )}
      {s.program && phone.needsGesture && !s.ready && (
        // A screen restored from the last visit hides the empty page's button: offer it here.
        <div className="listen-bar">
          <span>{s.error ?? "Saved screen. Tap to keep receiving."}</span>
          <StartButtons phone={phone} s={s} />
        </div>
      )}
      <main
        className={`screen ${s.program ? "" : "idle"}`}
        data-testid="screen"
        onClickCapture={(e) => {
          // Links in model-written text never take the phone off the app (see linkTapped).
          const a = (e.target as Element | null)?.closest?.("a[href]");
          if (!a) return;
          e.preventDefault();
          e.stopPropagation();
          phone.linkTapped(a.getAttribute("href") ?? "");
        }}
      >
        {s.program ? (
          <Renderer
            library={library}
            response={s.program}
            isStreaming={s.streaming}
            toolProvider={phone.toolProvider()}
            onParseResult={(r) => {
              if (r) defaults.current = r.stateDeclarations;
            }}
            onAction={(e) => phone.action(e, defaults.current)}
            initialState={phone.initialState}
            onStateUpdate={(st) => phone.stateChanged(st)}
          />
        ) : (
          <div className="empty">
            <Isolines level={level} source={{ x: 0.5, y: 0.08 }} intensity={0.8} levels={9} cell={12} />
            <div className="empty-body">
              <div className="label wordmark">
                Cicada <span className="n">·</span> receiver
              </div>
              <h1 className="headline">
                Interfaces that arrive <em>{s.transport === "wifi" ? "over Wi-Fi" : s.transport === "bluetooth" ? "by Bluetooth" : "by sound"}</em>.
              </h1>
              {phone.needsGesture && !s.ready ? <Listen phone={phone} s={s} /> : <p className="lede">{s.ready ? "Waiting for the laptop. Keep this page open." : s.error ?? "Starting…"}</p>}
            </div>
            <Coordinates s={s} />
          </div>
        )}
      </main>
      {s.toast && (
        <div className="toast" role="status" data-testid="toast">
          {s.toast}
        </div>
      )}
      <Details s={s} />
    </div>
  );
}

/**
 * Sound needs a tap before the browser lets the page use the microphone and speaker, and
 * Bluetooth needs one to show the device picker.
 */
function Listen({ phone, s }: { phone: Phone; s: Snapshot }) {
  return (
    <>
      <p className="lede">
        {s.transport === "bluetooth"
          ? "Turn Bluetooth on (airplane mode can stay on), then pick the laptop named Cicada."
          : "Put the phone near the laptop, screen up. It hears the laptop through the microphone, and answers through the speaker."}
      </p>
      <StartButtons phone={phone} s={s} />
      {s.audio && <p className="label settings">{s.audio.settings}</p>}
      {s.error && <p className="error">{s.error}</p>}
    </>
  );
}

/** Start listening by sound, or (A18) connect by Bluetooth where the browser has it. */
function StartButtons({ phone, s }: { phone: Phone; s: Snapshot }) {
  const connecting = s.link?.state === "connecting";
  if (s.transport === "bluetooth") {
    return (
      <button className="btn primary listen" onClick={() => void phone.useBluetooth()} disabled={connecting} data-testid="bluetooth">
        {connecting ? "Connecting…" : s.error ? "Try again" : "Connect by Bluetooth"}
      </button>
    );
  }
  const busy = s.mic === "starting";
  return (
    <span className="start-buttons">
      <button className="btn primary listen" onClick={() => void phone.start()} disabled={busy} data-testid="listen">
        {busy ? "Starting…" : s.mic === "denied" || s.mic === "failed" ? "Try again" : "Start listening"}
      </button>
      {s.canBluetooth && s.transport === "audio" && !busy && (
        <button className="btn ghost" onClick={() => void phone.useBluetooth()} data-testid="bluetooth">
          Use Bluetooth instead
        </button>
      )}
    </span>
  );
}

/** What this phone runs, in the console's coordinates style. */
function Coordinates({ s }: { s: Snapshot }) {
  return (
    <footer className="coords label" aria-hidden>
      {s.versions.library && <span>Library {s.versions.library}</span>}
      <span>Dictionary {s.versions.dictionary}</span>
      <span>{s.online ? "Online" : "No network"}</span>
    </footer>
  );
}

/** The over-the-air checklist (docs/GATE_C.md) asks for this: the phone's view of the run. */
function CopyLog({ s }: { s: Snapshot }) {
  const [copied, setCopied] = useState(false);
  const log = () =>
    JSON.stringify(
      { at: new Date().toISOString(), transport: s.transport, link: s.link, audio: s.audio, mic: s.mic, session: s.session, address: s.address, status: s.status.text, bytesIn: s.bytesIn, bytes: s.bytes, bytesOut: s.bytesOut, chips: s.chips, frames: s.frames, versions: s.versions, error: s.error },
      null,
      1,
    );
  return (
    <button
      className="btn copy"
      onClick={() =>
        void navigator.clipboard.writeText(log()).then(
          () => setCopied(true),
          () => setCopied(false),
        )
      }
    >
      {copied ? "Copied" : "Copy log"}
    </button>
  );
}

function Details({ s }: { s: Snapshot }) {
  const [open, setOpen] = useState(false);
  return (
    <section className={`sheet ${open ? "open" : ""}`}>
      <button className="sheet-toggle label" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? "▾" : "▴"} Details
      </button>
      {open && (
        <div className="sheet-body">
          <ul className="strip" aria-label="Statements">
            {s.chips.map((c) => (
              <li key={`${c.seq}:${c.state}`} className={`chip ${c.state}`}>
                {c.name}
              </li>
            ))}
          </ul>
          <dl className="facts">
            <dt>Transport</dt>
            <dd>{s.transport}</dd>
            {s.link && (
              <>
                <dt>Link</dt>
                <dd data-testid="link-state">
                  {s.link.state}
                  {s.link.device ? ` · ${s.link.device}` : ""}
                </dd>
              </>
            )}
            {s.audio && (
              <>
                <dt>Audio</dt>
                <dd>{s.audio.settings}</dd>
                <dt>Microphone</dt>
                <dd>
                  {s.mic}
                  {s.audio.sampleRate ? ` · ${s.audio.sampleRate / 1000} kHz` : ""}
                  {s.audio.device ? ` · ${s.audio.device}` : ""}
                </dd>
                <dt>Voice processing</dt>
                <dd>{s.mic !== "on" ? "–" : s.audio.processing.length ? `left on: ${s.audio.processing.join(", ")}` : "off"}</dd>
                <dt>Screen</dt>
                <dd>{s.mic === "on" ? (s.audio.wakeLock ? "kept on" : "may sleep: keep it awake") : "–"}</dd>
              </>
            )}
            <dt>Session</dt>
            <dd>{s.session ?? "–"}</dd>
            <dt>Address</dt>
            <dd>{s.address}</dd>
            <dt>Library</dt>
            <dd>{s.versions.library}</dd>
            <dt>Dictionary</dt>
            <dd>{s.versions.dictionary}</dd>
            {s.bytes && (
              <>
                <dt>OpenUI raw</dt>
                <dd data-testid="bytes-raw">{s.bytes.openuiRaw} B</dd>
                <dt>OpenUI codec A</dt>
                <dd data-testid="bytes-codec">{s.bytes.codecA} B</dd>
                <dt>JSON raw</dt>
                <dd data-testid="bytes-json">{s.bytes.jsonRaw} B</dd>
                <dt>JSON deflated</dt>
                <dd data-testid="bytes-json-deflated">{s.bytes.jsonDeflated} B</dd>
              </>
            )}
            <dt>Phone sent</dt>
            <dd>{s.bytesOut} B</dd>
          </dl>
          {s.error && <p className="error">{s.error}</p>}
          <CopyLog s={s} />
          <ol className="frames mono" aria-label="Frame log">
            {s.frames.slice(0, 30).map((f) => (
              <li key={f.id} className={f.direction}>
                {f.direction === "in" ? "←" : "→"} {f.type} m{f.msgId} s{f.seq}{f.frag !== null ? `.${f.frag}` : ""} {f.bytes} B
              </li>
            ))}
          </ol>
        </div>
      )}
      <p className="demo label">Demo data</p>
    </section>
  );
}
