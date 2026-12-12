import { library } from "@cicada/library";
import { Renderer } from "@openuidev/react-lang";
import { useRef, useState, useSyncExternalStore } from "react";
import type { Phone, Snapshot } from "./phone";

export function App({ phone }: { phone: Phone }) {
  const s = useSyncExternalStore(phone.subscribe, phone.snapshot);
  const defaults = useRef<Record<string, unknown>>({});
  return (
    <div className="phone">
      <header className="bar" aria-live="polite">
        <div className="bar-row">
          <span className={`dot ${s.level ? "on" : ""}`} aria-hidden />
          <span key={s.status.text} className={`status ${s.status.tone}`} data-testid="status">
            {s.status.text}
          </span>
          <span className="spacer" />
          {!s.online && <span className="badge">Offline</span>}
        </div>
        <div className="sub mono">{s.bytesIn > 0 ? `${s.bytesIn} B received` : " "}</div>
      </header>
      <main className="screen" data-testid="screen">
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
          />
        ) : (
          <div className="empty">
            <div className="wordmark">Cicada</div>
            <p>{s.ready ? "Waiting for the laptop. Keep this page open." : "Starting…"}</p>
          </div>
        )}
      </main>
      <Details s={s} />
    </div>
  );
}

function Details({ s }: { s: Snapshot }) {
  const [open, setOpen] = useState(false);
  return (
    <section className={`sheet ${open ? "open" : ""}`}>
      <button className="sheet-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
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
          <dl className="facts mono">
            <dt>Transport</dt>
            <dd>{s.transport}</dd>
            <dt>Session</dt>
            <dd>{s.session ?? "–"}</dd>
            <dt>Library</dt>
            <dd>{s.versions.library}</dd>
            <dt>Dictionary</dt>
            <dd>{s.versions.dictionary}</dd>
            <dt>Phone sent</dt>
            <dd>{s.bytesOut} B</dd>
          </dl>
          {s.error && <p className="error">{s.error}</p>}
          <ol className="frames mono" aria-label="Frame log">
            {s.frames.slice(0, 30).map((f) => (
              <li key={f.id} className={f.direction}>
                {f.direction === "in" ? "←" : "→"} {f.type} m{f.msgId} s{f.seq} {f.bytes} B
              </li>
            ))}
          </ol>
        </div>
      )}
      <p className="demo">Demo data</p>
    </section>
  );
}
