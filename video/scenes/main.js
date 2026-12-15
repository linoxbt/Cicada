// The Cicada demo film, drawn as a pure function of time: render(t) sets every element for the
// frame at t seconds. video/render.mjs steps it frame by frame and pipes the frames to ffmpeg.
import { paint } from "../../packages/look/src/isolines.ts";
import { buildEvents, timeline } from "./events.js";

const W = 1920;
const H = 1080;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const P = (t, a, b) => clamp((t - a) / (b - a));
const lerp = (a, b, x) => a + (b - a) * x;
const eo = (x) => 1 - Math.pow(1 - x, 3);
const eio = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const ex = (x) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x));
const back = (x) => 1 + 2.70158 * Math.pow(x - 1, 3) + 1.70158 * Math.pow(x - 1, 2);
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const op = (el, o) => (el.style.opacity = String(clamp(o)));
const tf = (el, s) => (el.style.transform = s);
/** Fade in over [a, a+d], out over [b, b+d]. */
const win = (t, a, b, d = 0.35) => Math.min(eo(P(t, a, a + d)), 1 - eio(P(t, b, b + d)));

// The mark: a dot and three arcs (apps/receiver/public/icon-512.png), in the signal colour.
const ARC = 48 * (Math.PI / 180);
const ARCS = [100, 170, 240].map((r) => ({ r, len: r * 2 * ARC }));
function markSvg(width = 30) {
  const arcs = ARCS.map(({ r }, i) => {
    const x = 178 + r * Math.cos(ARC);
    return `<path class="arc a${i}" d="M ${x.toFixed(1)} ${(256 - r * Math.sin(ARC)).toFixed(1)} A ${r} ${r} 0 0 1 ${x.toFixed(1)} ${(256 + r * Math.sin(ARC)).toFixed(1)}" stroke="#00e5ff" stroke-width="${width}" fill="none"/>`;
  }).join("");
  return `<circle class="dot" cx="178" cy="256" r="27" fill="#00e5ff"/>${arcs}`;
}
/** Draws the mark in over [a, a+1.0]. */
function drawMark(svg, t, a) {
  const dot = $(".dot", svg);
  const s = back(P(t, a, a + 0.45));
  dot.setAttribute("r", String(27 * Math.max(0, s)));
  $$(".arc", svg).forEach((p, i) => {
    const len = ARCS[i].len;
    const k = eo(P(t, a + 0.12 + i * 0.13, a + 0.5 + i * 0.13));
    p.setAttribute("stroke-dasharray", `${len}`);
    p.setAttribute("stroke-dashoffset", `${len * (1 - k)}`);
    p.style.opacity = k > 0 ? "1" : "0";
  });
}

const ICON = {
  wifi: `<svg viewBox="0 0 100 100"><path d="M10 40 Q50 5 90 40"/><path d="M24 56 Q50 32 76 56"/><path d="M38 71 Q50 60 62 71"/><circle cx="50" cy="84" r="4" fill="#eef4f6"/></svg>`,
  cell: `<svg viewBox="0 0 100 100"><path d="M18 86 V70"/><path d="M38 86 V56"/><path d="M58 86 V40"/><path d="M78 86 V22"/></svg>`,
  cable: `<svg viewBox="0 0 100 100"><path d="M30 20 V40 M50 20 V40 M22 40 H58 V58 Q58 70 40 70 Q22 70 22 58 Z"/><path d="M40 70 V82 Q40 92 54 92 H86"/></svg>`,
  plane: `<svg viewBox="0 0 24 24"><path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z"/></svg>`,
  cloudOff: `<svg viewBox="0 0 64 64"><path d="M20 46h26a10 10 0 0 0 2-19.8A15 15 0 0 0 20 22a12 12 0 0 0 0 24z"/><path d="M10 10l44 44"/></svg>`,
};

const PROGRAM = `root=Stack([hdr,frm,ok])
hdr=CardHeader("Register household","Flood relief, Ward 4")
$nm=""
$ph=""
$sz="1"
$nd="food"
frm=Form("reg",btns,[fNm,fPh,fSz,fNd])
fNm=FormControl("Head of household",Input("nm","Full name","text",{required:true},$nm))
fPh=FormControl("Phone",Input("ph","080","text",null,$ph))
fSz=FormControl("People",Select("sz",[SelectItem("1","1"),SelectItem("3","2-4"),SelectItem("5","5+")],null,null,$sz))
fNd=FormControl("Urgent need",Select("nd",[SelectItem("food","Food"),SelectItem("water","Water"),...],null,null,$nd))
reg=Mutation("register_household",{name:$nm,phone:$ph,size:$sz,need:$nd})
btns=Buttons([Button("Register",Action([@Run(reg),@ToAssistant("Registered household",{need:$nd})]),"primary")])
ok=reg.status=="success"?Callout("success","Registered","Packs: "+...):null`.split("\n");

function hiLine(line) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const i = line.indexOf("=");
  const name = line.slice(0, i);
  const rest = esc(line.slice(i)).replace(/("[^"]*")/g, '<span class="str">$1</span>');
  return `<span class="nm">${esc(name)}</span>${rest}`;
}

/** What the captions show: the narration as written, not as spelled for the voice. */
const CAPTION_FIX = [
  [/Open U I/g, "OpenUI"],
  [/G G wave/g, "ggwave"],
  [/Jason/g, "JSON"],
  [/H, zero zero four two,/g, "H-0042"],
  [/H, zero zero four two/g, "H-0042"],
  [/follow up/g, "follow-up"],
];
const NO_CAPTION = new Set(["open-0", "open-4", "close-0", "close-1"]);
const FIG = {
  open: "FIG. 00 — SIGNAL",
  problem: "FIG. 01 — THE LAST METER",
  idea: "FIG. 02 — THE IDEA",
  how: "FIG. 03 — HOW IT WORKS",
  demo: "FIG. 04 — LIVE DEMO",
  first: "FIG. 04 — LIVE DEMO · FIRST SCREEN",
  register: "FIG. 04 — LIVE DEMO · THE TAP",
  patch: "FIG. 04 — LIVE DEMO · ONLY THE CHANGE",
  recover: "FIG. 04 — LIVE DEMO · A LOST CARD",
  proof: "FIG. 05 — PROOF",
  close: "FIG. 06 — CICADA",
};

let cues, events, chirps, cap, tl;
const els = {};

window.setup = async (data) => {
  ({ cues, chirps, capture: cap } = data);
  events = buildEvents(cues);
  tl = timeline(cues);
  build();
  await document.fonts.ready;
  return events;
};

// ---------------------------------------------------------------------------------------------
// Sound level, from the same events the mixer plays.

function chirpLevel(t, filter = () => true) {
  let best = 0;
  let pan = 0;
  for (const e of events) {
    if (e.kind !== "chirp" || !filter(e)) continue;
    const m = chirps[e.name];
    const k = Math.floor((t - e.t) * 100);
    if (k < 0 || k >= m.env.length) continue;
    const peak = m.peak ?? (m.peak = Math.max(...m.env));
    const v = (m.env[k] / peak) * Math.pow(10, Math.max(-12, e.gain + 6) / 40);
    if (v > best) {
      best = v;
      pan = e.pan;
    }
  }
  return { level: clamp(best), pan };
}

// ---------------------------------------------------------------------------------------------
// Build the DOM once.

function build() {
  $(".brand .mark").innerHTML = markSvg(34);
  const root = $("#scenes");
  const scene = (id, html) => {
    const d = document.createElement("div");
    d.className = "scene";
    d.id = `sc-${id}`;
    d.innerHTML = html;
    root.appendChild(d);
    els[id] = d;
    return d;
  };

  scene(
    "open",
    `<canvas class="scope" width="${W}" height="${H}"></canvas>
     <div class="abs hero" id="o-listen" style="left:0;right:0;top:330px;text-align:center">Listen.</div>
     <div class="skel card">
       <div class="h"></div><div class="s"></div>
       <div class="grp g-form"><div class="f"><div class="l"></div><div class="i"></div></div><div class="f"><div class="l"></div><div class="i"></div></div></div>
       <div class="btn"></div>
       <div class="tbl"><div><i style="width:40%"></i><i style="width:14%;margin-left:auto"></i></div><div><i style="width:52%"></i><i style="width:10%;margin-left:auto"></i></div><div><i style="width:34%"></i><i style="width:12%;margin-left:auto"></i></div></div>
     </div>
     <div class="nots">
       <div class="not">${ICON.wifi}<div class="strike"></div><div class="label lbl">NO WI-FI</div></div>
       <div class="not">${ICON.cell}<div class="strike"></div><div class="label lbl">NO CELL SIGNAL</div></div>
       <div class="not">${ICON.cable}<div class="strike"></div><div class="label lbl">NO CABLE</div></div>
     </div>
     <div class="logo"><svg viewBox="0 0 512 512">${markSvg(30)}</svg><div class="word">CICADA</div><div class="tag">Interfaces that arrive <em>by sound</em>.</div></div>`,
  );

  scene(
    "problem",
    `<div class="p-left">
       <div class="label">FIELD REPORT · WARD 4 · <b>FLOOD</b></div>
       <div style="position:relative;height:420px">
         <div class="big p-line abs">The towers<br>go down.</div>
         <div class="big p-line abs">Every app needs<br>a network for<br>each new screen.</div>
         <div class="big p-line abs">One laptop<br>still has a link.</div>
         <div class="big p-line abs">The phone has<br><em>nothing.</em></div>
       </div>
     </div>
     <div class="tower"><svg viewBox="0 0 300 420"><path d="M150 120 L90 400 M150 120 L210 400 M110 300 H190 M122 240 H178 M134 180 H166 M100 350 L200 250 M200 350 L100 250"/><g class="arcs"><path d="M115 70 Q150 30 185 70"/><path d="M95 50 Q150 -10 205 50"/><circle cx="150" cy="100" r="9" fill="#00e5ff" stroke="none"/></g><path class="x" d="M110 30 L190 110 M190 30 L110 110" stroke="#ff6b6b" stroke-width="9" opacity="0"/></svg></div>
     <div class="nos label" style="color:#ff6b6b">NO SERVICE</div>
     <div class="laptop-sm"><div class="scr"><svg viewBox="0 0 512 512" style="width:110px;height:110px">${markSvg(30)}</svg></div><div class="base"></div><div class="label" style="margin-top:22px;text-align:center"><b>●</b> RELIEF POST · ONLINE</div></div>
     <div class="link"></div>
     <div class="phone-sm"><div class="bar"><span>09:41</span><span style="color:#ff6b6b">NO SERVICE</span></div><div class="err">${ICON.cloudOff}<div style="margin-top:18px">Couldn't load this screen.<br>Check your connection.</div></div></div>`,
  );

  const code8 = PROGRAM.slice(0, 9).map((l) => (l.length > 44 ? l.slice(0, 43) + "…" : l));
  scene(
    "idea",
    `<div class="tagrow"><div class="label"><b>01</b> AI WRITES THE SCREEN</div><div class="label"><b>02</b> SOUND CARRIES IT</div><div class="label"><b>03</b> THE PHONE BUILDS IT</div></div>
     <div class="dev-laptop"><div class="scr">${code8.map((l) => `<div class="ln">${hiLine(l)}</div>`).join("")}</div><div class="base"></div><div class="label" style="margin-top:24px;text-align:center"><b>●</b> LAPTOP · MODEL + SPEAKER</div></div>
     <div class="dev-phone"><div class="bar"><span>09:41</span>${ICON.plane}</div>
       <div class="blk b0" style="height:44px;width:70%"></div>
       <div class="blk b1" style="height:16px;width:46%;margin-top:10px"></div>
       <div class="blk b2" style="height:52px"></div><div class="blk b3" style="height:52px"></div><div class="blk b4" style="height:52px"></div>
       <div class="blk b5" style="height:50px;width:44%;background:#00e5ff;border:0"></div>
     </div>
     <div class="label" style="position:absolute;left:1300px;width:500px;top:880px;text-align:center"><b>✈</b> PHONE · AIRPLANE MODE</div>
     <div class="dim-line"></div><div class="dim-lbl label">THE LAST METER · <b>≈ 1 M</b></div>`,
  );

  scene(
    "how",
    `<div class="card code">${PROGRAM.map((l) => `<div class="ln" data-len="${l.length}"><span class="sz">${l.length} B</span>${hiLine(l)}</div>`).join("")}</div>
     <div class="frame-diag"><div class="hd">HEADER 6 B</div><div class="pl">PAYLOAD · ONE STATEMENT, COMPRESSED</div><div class="crc">CRC 1 B</div></div>
     <div class="frame-cap label"><span>ONE FRAME</span><span><b>≤ 120 B</b></span></div>
     <div class="fstream">${[17, 24, 59, 12, 12, 12, 13, 73, 87, 62, 35, 93, 77, 49, 12].map((n, i) => `<div class="fr" style="width:${n * 0.9 + 52}px"><span>${i === 0 ? "HELLO" : i === 14 ? "END" : "STMT"}</span><b>${n} B</b></div>`).join("")}</div>
     <div class="fstream-cap label">THE FIRST SCREEN · <b>14 STATEMENTS · 14 FRAMES</b> · REAL SIZES FROM THE LIVE RUN</div>
     <canvas class="scope" width="${W}" height="${H}"></canvas>
     <div class="stages">
       <div class="label" style="margin-bottom:18px">THE PIPELINE · <b id="h-bytes">873 B</b></div>
       <div class="stage"><div class="n">01</div><div><div class="t">Write</div><div class="d">The model writes OpenUI Lang, one statement at a time.</div></div></div>
       <div class="stage"><div class="n">02</div><div><div class="t">Compress</div><div class="d">A dictionary built from real interfaces: 873 B becomes 516 B.</div></div></div>
       <div class="stage"><div class="n">03</div><div><div class="t">Frame</div><div class="d">Frames of up to 120 bytes, each checked by a CRC.</div></div></div>
       <div class="stage"><div class="n">04</div><div><div class="t">Chirp</div><div class="d">ggwave turns every frame into sound.</div></div></div>
     </div>
     <div class="rate"><div class="label">SOUND IS SLOW</div><div class="num">≈ 9<small> B/s</small></div><div class="label" style="margin-top:24px">MEASURED IN THE LIVE DEMO · <b>8.7 B/S</b></div></div>
     <div class="bars">
       <div class="label">THE FIRST SCREEN · SAME FORM, THREE ENCODINGS</div>
       <div class="brow us"><div class="head"><span class="name">Cicada · OpenUI Lang + dictionary codec</span><span class="val" data-v="516">0 B</span></div><div class="track"><div class="fill" data-v="516"></div></div></div>
       <div class="brow"><div class="head"><span class="name">JSON, deflated</span><span class="val" data-v="735">0 B</span></div><div class="track"><div class="fill" data-v="735"></div></div></div>
       <div class="brow"><div class="head"><span class="name">JSON, raw</span><span class="val" data-v="3190">0 B</span></div><div class="track"><div class="fill" data-v="3190"></div></div></div>
     </div>
     <div class="cmp">
       <div class="card c0"><div class="label">UPDATE · CLINIC TABLE</div><div class="row us"><span>Cicada patch</span><b>77 B</b></div><div class="row"><span>JSON, deflated</span><b>808 B</b></div><div class="pct">−90%</div></div>
       <div class="card c1"><div class="label">UPDATE · CHILDREN UNDER 5</div><div class="row us"><span>Cicada patch</span><b>53 B</b></div><div class="row"><span>JSON, deflated</span><b>834 B</b></div><div class="pct">−94%</div></div>
     </div>`,
  );

  // The live demo: one stage shared by five scenes, under a camera.
  const stage = document.createElement("div");
  stage.className = "scene";
  stage.id = "sc-stage";
  stage.innerHTML = `<div class="stage-wrap">
      <div class="dev-lbl label" style="left:80px;top:128px"><i></i>LAPTOP · ONLINE · MODEL + SPEAKER</div>
      <div class="laptop"><div class="scr"><img id="img-con" alt=""></div><div class="base"></div></div>
      <div class="dev-lbl label off" style="left:1372px;top:104px"><i></i>PHONE · AIRPLANE MODE</div>
      <div class="phone"><div class="scr"><img id="img-phone" alt=""></div></div>
      <div class="ripple" style="left:1432.7px;top:602.4px"></div>
      <div class="ripple r2" style="left:1432.7px;top:602.4px"></div>
    </div>`;
  root.appendChild(stage);
  els.stage = stage;

  scene("demo", `<div class="chip" style="left:56px;top:112px"><b>LIVE</b> cicada-pi.vercel.app · two tabs, broadcast transport</div>`);
  scene(
    "first",
    `<div class="speed">TIME-LAPSE</div>
     <div class="chip ch0" style="left:120px;top:880px">MODEL ANSWERED · <b>14 STATEMENTS</b> · 516 B</div>
     <div class="chip ch1 ok" style="left:120px;top:880px">FIRST SCREEN COMPLETE · <b>EVERY STATEMENT ACKED</b></div>`,
  );
  scene(
    "register",
    `<div class="chip ch0" style="left:120px;top:150px">TYPING · <b>0 B</b> ON THE AIR</div>
     <div class="chip ch1" style="left:120px;top:150px">← ACTION · <b>REGISTER</b> · PHONE TO LAPTOP</div>
     <div class="chip ch2" style="left:120px;top:150px">RPC register_household → <b>H-0042</b></div>
     <div class="chip ch3 ok" style="left:120px;top:150px">REGISTERED · <b>PACKS: 3</b></div>`,
  );
  scene(
    "patch",
    `<div class="chip ch0" style="left:120px;top:150px">→ PATCH · <b>3 STATEMENTS</b> · 77 B</div>
     <div class="chip ch1 ok" style="left:120px;top:150px">TYPED VALUES KEPT · <b>NOTHING RELOADED</b></div>`,
  );
  scene(
    "recover",
    `<div class="cards3" style="left:120px;top:136px">
       <div class="c3"><div class="k">$ch</div><div class="st">WAITING</div></div>
       <div class="c3"><div class="k">fCh</div><div class="st">WAITING</div></div>
       <div class="c3"><div class="k">frm</div><div class="st">WAITING</div></div>
     </div>
     <div class="chip ch0 bad" style="left:120px;top:256px">✕ fCh LOST · <b style="color:#ff6b6b">DROPPED ON PURPOSE</b></div>
     <div class="chip ch1 warn" style="left:120px;top:256px">← NACK · <b style="color:#f2c14e">SEND fCh AGAIN</b></div>
     <div class="chip ch2 ok" style="left:120px;top:256px">✓ fCh RESENT · <b>CHILDREN UNDER 5</b></div>`,
  );

  scene(
    "proof",
    `<div class="grid4">
       <div class="card stat"><div class="label">THE PROTOCOL</div><div class="num c">1×</div><div class="what">Every frame is checked. Lost frames are asked for again. Each tap runs exactly once.</div><div class="src">CRC-8 · NACK · call keys<br>integration test 3</div></div>
       <div class="card stat"><div class="label">FIRST SCREEN</div><div class="num" data-to="10" data-fmt="frac">0/10</div><div class="what">runs delivered the full first screen at one meter.</div><div class="src">Simulated room · Gate C<br>not yet over real air</div></div>
       <div class="card stat"><div class="label">RECOVERY</div><div class="num c" data-to="99.5" data-fmt="pct">0%</div><div class="what">of runs recovered fully with 30% of frames lost.</div><div class="src">Link simulation · M7<br>bar: 95%</div></div>
       ${
         cues.cut === "short"
           ? `<div class="card stat"><div class="label">ANY LINK</div><div class="num">3</div><div class="what">Sound, Wi-Fi or Bluetooth carry the same bytes, to one phone or a room of them.</div><div class="src">Wi-Fi: browser test, two phones<br>Bluetooth: not yet on a real radio</div></div>`
           : `<div class="card stat"><div class="label">OFFLINE</div><div class="num">0 bars</div><div class="what">The phone app installs once, then runs with no network at all.</div><div class="src">Installable web app · M11</div></div>`
       }
     </div>`,
  );

  scene(
    "close",
    `<div class="words"><div>No internet.</div><div>No data plan.</div><div>Just sound.</div></div>
     <div class="endcard"><svg viewBox="0 0 512 512">${markSvg(30)}</svg><div class="word">CICADA</div><div class="tag">Interfaces that arrive <em>by sound</em>.</div><div class="url">cicada-pi.vercel.app</div><div class="label meta">BUILT WITH OPENUI · BURN THE CHAT · WILDCARD TRACK</div></div>`,
  );
}

// ---------------------------------------------------------------------------------------------
// Captured frames of the live app.

function shotAt(list, ct) {
  let lo = 0;
  let hi = list.length - 1;
  if (ct <= list[0].t) return list[0].file;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (list[mid].t <= ct) lo = mid;
    else hi = mid - 1;
  }
  return list[lo].file;
}
async function setImg(img, src) {
  if (img.dataset.src === src) return;
  img.dataset.src = src;
  img.src = src;
  await img.decode().catch(() => {});
}
/** Piecewise-linear map from film time to capture time. */
function mapAnchors(t, anchors) {
  if (t <= anchors[0][0]) return { ct: anchors[0][1], rate: 0 };
  for (let i = 1; i < anchors.length; i++) {
    const [t0, c0] = anchors[i - 1];
    const [t1, c1] = anchors[i];
    if (t <= t1) return { ct: lerp(c0, c1, (t - t0) / (t1 - t0)), rate: (c1 - c0) / (t1 - t0) };
  }
  return { ct: anchors[anchors.length - 1][1], rate: 0 };
}

function demoAnchors() {
  const { scene, S, E } = tl;
  const ev = Object.fromEntries(cap.events.map((e) => [e.name, e.t]));
  return [
    [scene("demo").start, ev.prompt],
    [scene("first").start, ev.prompt],
    [S("first", 0, 2.5), ev.send1],
    [S("first", 1, 1.4), ev.send1 + 4.5],
    [S("first", 2, 0.6), ev.header],
    // The live phone shows the header, then the whole form once its last statement lands (74.1 s).
    [S("first", 3, 0.35), ev.send1 + 57.2],
    [E("first", 3, -0.2), ev["first-done"]],
    [scene("register").start, ev.typing - 0.2],
    [S("register", 1, 1.9), ev.typed + 0.05],
    [S("register", 1, 2.2), ev.register],
    [S("register", 3, 0.0), ev.registered],
    [scene("patch").start, ev.registered + 1.5],
    [S("patch", 0, 3.5), ev.clinics],
    [scene("patch").end, ev.clinics + 3],
    [scene("recover").start, ev.send3 - 1.2],
    [S("recover", 1, 0.2), ev.send3],
    [S("recover", 2, 0.6), ev["waiting-card"]],
    [S("recover", 3, 2.8), ev.children],
    [scene("recover").end, ev["all-done"] + 1.5],
  ];
}

function camera(t) {
  const { scene, S, E } = tl;
  // [start, focus x, focus y, zoom, transition seconds]
  const keys = [
    [scene("demo").start, 960, 560, 0.9, 0],
    [scene("demo").start + 0.1, 960, 548, 1.0, 3.0],
    [scene("first").start, 600, 430, 1.6, 1.3],
    [S("first", 1, 0.3), 960, 548, 1.0, 1.4],
    [S("first", 2, 0.4), 1330, 585, 1.2, 1.6],
    [scene("register").start, 1360, 585, 1.22, 1.3],
    [S("register", 2, 0.1), 1160, 548, 1.06, 1.4],
    [S("register", 3, -0.4), 1360, 585, 1.22, 1.0],
    [scene("patch").start + 0.3, 1360, 600, 1.24, 1.5],
    [scene("recover").start, 960, 548, 1.0, 1.4],
    [S("recover", 2, 0.1), 1360, 585, 1.24, 1.3],
    [S("recover", 3, 2.3), 1360, 600, 1.24, 1.0],
    [scene("recover").end - 0.8, 960, 548, 0.96, 1.2],
  ];
  let [, x, y, s] = keys[0];
  for (let i = 1; i < keys.length; i++) {
    const [k0, kx, ky, ks, d] = keys[i];
    if (t < k0) break;
    const f = eio(P(t, k0, k0 + d));
    x = lerp(x, kx, f);
    y = lerp(y, ky, f);
    s = lerp(s, ks, f);
  }
  return { x, y, s, apply: (px, py) => [W / 2 + (px - x) * s, H / 2 + (py - y) * s] };
}

// ---------------------------------------------------------------------------------------------
// Frame.

const bg = () => $("#bg").getContext("2d");
const air = () => $("#air").getContext("2d");

window.render = async (t) => {
  const { scene, S, E } = tl;
  const total = cues.total;

  // Scene visibility with short cross-fades.
  for (const sc of cues.scenes) {
    const el = els[sc.id];
    op(el, win(t, sc.start - 0.3, sc.end - 0.3, 0.45));
  }
  const demoA = scene("demo").start;
  const demoB = scene("recover").end;
  op(els.stage, win(t, demoA - 0.3, demoB - 0.35, 0.6));

  // Sound level and the isoline background.
  const lv = chirpLevel(t);
  const level = lv.level;
  const active = (id) => t >= scene(id).start - 0.4 && t <= scene(id).end + 0.4;
  let source = { x: 0.5, y: 0.5 };
  let intensity = 0.55;
  if (active("open")) intensity = 0.25 + 0.65 * eo(P(t, 0.2, 3.0));
  if (active("problem")) intensity = 0.55;
  if (active("idea")) source = { x: 0.33, y: 0.55 };
  if (active("how")) intensity = 0.3;
  if (t >= demoA - 0.4 && t <= demoB + 0.4) {
    intensity = 0.32;
    source = lv.pan > 0 ? { x: 0.8, y: 0.55 } : { x: 0.62, y: 0.52 };
  }
  if (active("proof")) intensity = 0.4;
  if (active("close")) intensity = 0.7;
  const ctx = bg();
  paint(ctx, { t, level, source, width: W, height: H, cell: 15, levels: 10, intensity });

  // Water: rises through the problem, drains through the idea.
  const water = lerp(0, 300, eio(P(t, scene("problem").start + 0.5, S("problem", 1, 2)))) * (1 - eio(P(t, scene("idea").start, scene("idea").start + 3)));
  $("#water").style.height = `${water}px`;

  // Chrome.
  const chromeOn = win(t, scene("problem").start - 0.2, S("close", 1, -0.6), 0.6);
  op($("#chrome"), chromeOn);
  const cur = cues.scenes.find((s) => t >= s.start && t < s.end) ?? cues.scenes[cues.scenes.length - 1];
  const [figA, figB] = FIG[cur.id].split(" — ");
  $("#fig").innerHTML = `${figA} — <b>${figB}</b>`;
  const oa = $("#onair");
  const live = level > 0.05;
  oa.classList.toggle("live", live);
  $("span", oa).textContent = live ? (lv.pan > 0 ? "ON THE AIR · PHONE" : "ON THE AIR · LAPTOP") : "STANDBY";
  const secs = Math.floor(t);
  $("#tc").textContent = `T+${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}:${String(Math.floor((t % 1) * 30)).padStart(2, "0")}`;
  $("#prog").style.width = `${(t / total) * 100}%`;

  // Captions.
  let capText = "";
  let capOp = 0;
  for (const sc of cues.scenes) {
    sc.sentences.forEach((s, i) => {
      if (NO_CAPTION.has(`${sc.id}-${i}`)) return;
      const o = win(t, s.start - 0.12, s.end + 0.12, 0.16);
      if (o > capOp) {
        capOp = o;
        capText = CAPTION_FIX.reduce((x, [a, b]) => x.replace(a, b), s.text);
      }
    });
  }
  const cs = $("#caption span");
  if (cs.textContent !== capText) cs.textContent = capText;
  op($("#caption"), capOp);

  // Fade from and to black.
  op($("#fade"), Math.max(1 - P(t, 0, 0.9), P(t, total - 1.4, total)));

  // Air arcs (idea and demo): drawn in screen space.
  const a = air();
  a.clearRect(0, 0, W, H);

  renderOpen(t);
  renderProblem(t);
  renderIdea(t, a);
  renderHow(t);
  await renderDemo(t, a);
  renderProof(t);
  renderClose(t);
};

// ---------------------------------------------------------------------------------------------
// Scenes.

function scope(ctx, t, t0, dur, { y = 540, amp = 200, x0 = 0, x1 = W, alpha = 1, travel = 1.6, name = "m" }) {
  ctx.clearRect(0, 0, W, H);
  if (alpha <= 0) return;
  const m = chirps[name];
  const peak = m.peak ?? (m.peak = Math.max(...m.env));
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = "#00e5ff";
  ctx.shadowColor = "rgba(0,229,255,0.8)";
  ctx.shadowBlur = 18;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  for (let x = x0; x <= x1; x += 2) {
    const tau = t - t0 - ((x1 - x) / (x1 - x0)) * travel;
    const k = Math.floor(tau * 100);
    const e = k >= 0 && k < m.env.length ? m.env[k] / peak : 0;
    const edge = Math.min(1, (x - x0) / 120, (x1 - x) / 120);
    const v = e * edge * (Math.sin(x * 0.115 - t * 31) * 0.62 + Math.sin(x * 0.043 + t * 13) * 0.38);
    const yy = y + v * amp;
    if (x === x0) ctx.moveTo(x, yy);
    else ctx.lineTo(x, yy);
  }
  ctx.stroke();
  ctx.restore();
}

function renderOpen(t) {
  const { scene, S, E } = tl;
  const sc = scene("open");
  if (t > sc.end + 0.5) return;
  const root = els.open;
  const chirpT = events.find((e) => e.kind === "chirp" && e.t < 2).t;
  const s1 = S("open", 1);
  scope($(".scope", root).getContext("2d"), t, chirpT, 4, { alpha: 1 - P(t, s1 + 0.1, s1 + 0.8), amp: 170, y: 600 });

  const listen = $("#o-listen", root);
  const lA = S("open", 0, -0.1);
  op(listen, win(t, lA, s1 - 0.25, 0.3));
  listen.style.filter = `blur(${(1 - eo(P(t, lA, lA + 0.6))) * 14}px)`;
  tf(listen, `translateY(${(1 - eo(P(t, lA, lA + 0.8))) * 20}px)`);

  const skel = $(".skel", root);
  const s3 = scene("open").sentences[3];
  op(skel, win(t, s1 + 0.75, s3.start - 0.75, 0.45));
  tf(skel, `translate(-50%, -50%) scale(${lerp(0.94, 1, eo(P(t, s1 + 0.75, s1 + 1.6)))})`);
  const parts = [$(".h", skel), $(".s", skel), ...$$(".f", skel), $(".btn", skel), $(".tbl", skel)];
  parts.forEach((p, i) => {
    const k = eo(P(t, s1 + 0.75 + i * 0.1, s1 + 1.15 + i * 0.1));
    op(p, k);
    tf(p, `translateY(${(1 - k) * 12}px)`);
  });
  const s2 = scene("open").sentences[2];
  const d2 = s2.end - s2.start;
  const hls = [$(".g-form", skel), $(".btn", skel), $(".tbl", skel)];
  const at = [0.04, 0.36, 0.64, 1.15];
  hls.forEach((el, i) => el.classList.toggle("hl", t >= s2.start + d2 * at[i] && t < s2.start + d2 * at[i + 1]));

  const nots = $(".nots", root);
  op(nots, win(t, s3.start - 0.25, S("open", 4, -0.45), 0.35));
  const d3 = s3.end - s3.start;
  $$(".not", nots).forEach((n, i) => {
    const a0 = s3.start + d3 * [0.0, 0.33, 0.66][i] - 0.15;
    const k = eo(P(t, a0, a0 + 0.4));
    op(n, k);
    tf(n, `translateY(${(1 - k) * 24}px)`);
    const st = $(".strike", n);
    tf(st, `rotate(-38deg) scaleX(${ex(P(t, a0 + 0.2, a0 + 0.5))})`);
    $("svg", n).style.opacity = String(1 - 0.55 * P(t, a0 + 0.3, a0 + 0.6));
  });

  const logo = $(".logo", root);
  const L = S("open", 4, -0.05);
  op(logo, P(t, L - 0.05, L));
  drawMark($("svg", logo), t, L);
  const word = $(".word", logo);
  const wk = eo(P(t, L + 0.3, L + 1.4));
  op(word, wk);
  word.style.letterSpacing = `${lerp(0.9, 0.42, wk)}em`;
  const tag = $(".tag", logo);
  const tk = eo(P(t, L + 0.9, L + 1.6));
  op(tag, tk);
  tf(tag, `translateY(${(1 - tk) * 14}px)`);
  tf(logo, `translate(-50%, -50%) scale(${lerp(1.0, 0.94, P(t, L + 1.6, sc.end + 0.4))})`);
}

function renderProblem(t) {
  const { scene, S, E } = tl;
  const sc = scene("problem");
  if (t < sc.start - 0.5 || t > sc.end + 0.5) return;
  const root = els.problem;
  const lines = $$(".p-line", root);
  lines.forEach((l, i) => {
    const a = S("problem", i, -0.2);
    const b = i < 3 ? S("problem", i + 1, -0.75) : sc.end;
    const k = win(t, a, b, 0.32);
    op(l, k);
    tf(l, `translateY(${(1 - eo(P(t, a, a + 0.5))) * 30 - eio(P(t, b, b + 0.4)) * 20}px)`);
    l.style.filter = `blur(${(1 - eo(P(t, a, a + 0.4))) * 8}px)`;
  });
  op($(".label", $(".p-left", root)), eo(P(t, sc.start, sc.start + 0.6)));

  const tower = $(".tower", root);
  op(tower, win(t, sc.start + 0.2, S("problem", 1, -0.3), 0.5));
  const dead = P(t, S("problem", 0, 1.6), S("problem", 0, 2.4));
  op($(".arcs", tower), 1 - dead + (dead < 1 ? Math.sin(t * 20) * 0.15 * dead : 0));
  $(".x", tower).setAttribute("opacity", String(eo(P(t, S("problem", 0, 2.2), S("problem", 0, 2.6)))));
  op($(".nos", root), win(t, S("problem", 0, 2.4), S("problem", 1, -0.3), 0.3));

  const ph = $(".phone-sm", root);
  const pA = S("problem", 1, 0.2);
  op(ph, eo(P(t, pA, pA + 0.6)) * (1 - 0.55 * P(t, S("problem", 3, 0), S("problem", 3, 0.8))));
  tf(ph, `translateY(${(1 - eo(P(t, pA, pA + 0.7))) * 40}px)`);
  ph.style.borderColor = t > S("problem", 3, 0.2) ? `rgba(255,107,107,${0.35 + 0.25 * Math.sin(t * 6)})` : "";

  const lap = $(".laptop-sm", root);
  const lA = S("problem", 2, 0);
  op(lap, eo(P(t, lA, lA + 0.6)));
  tf(lap, `translateY(${(1 - eo(P(t, lA, lA + 0.7))) * 40}px)`);
  const link = $(".link", root);
  op(link, P(t, lA + 0.4, lA + 0.8) * (0.6 + 0.4 * Math.sin(t * 5)));
  tf(link, `scaleY(${eo(P(t, lA + 0.3, lA + 1.0))})`);
}

function renderIdea(t, a) {
  const { scene, S, E } = tl;
  const sc = scene("idea");
  if (t < sc.start - 0.5 || t > sc.end + 0.5) return;
  const root = els.idea;
  const lap = $(".dev-laptop", root);
  const ph = $(".dev-phone", root);
  const k0 = eo(P(t, sc.start, sc.start + 0.8));
  op(lap, k0);
  op(ph, k0);
  tf(lap, `translateX(${(1 - k0) * -50}px)`);
  tf(ph, `translateX(${(1 - k0) * 50}px)`);
  const dl = $(".dim-line", root);
  tf(dl, `scaleX(${eio(P(t, S("idea", 0, 0.4), S("idea", 0, 1.3)))})`);
  op($(".dim-lbl", root), P(t, S("idea", 0, 1.0), S("idea", 0, 1.5)) * (1 - P(t, S("idea", 2, 0), S("idea", 2, 0.5)) * 0.6));
  $$(".tagrow .label", root).forEach((l, i) => {
    const at = S("idea", i + 1, 0);
    op(l, eo(P(t, at, at + 0.5)) * (t < S("idea", 3, 2.2) || i === 2 ? 1 : 0.6));
  });
  // The model writes: lines appear during sentence 1.
  $$(".ln", lap).forEach((ln, i) => {
    const at = S("idea", 1, 0.2 + i * tl.step("idea", 1, 8, 0.42, 0.4));
    const k = P(t, at, at + 0.4);
    op(ln, k > 0 ? 1 : 0.0);
    ln.style.clipPath = `inset(0 ${(1 - k) * 100}% 0 0)`;
  });
  // The phone builds blocks as the sound arrives.
  $$(".blk", ph).forEach((b, i) => {
    const at = S("idea", 3, 0.4 + i * tl.step("idea", 3, 6, 0.45, 0.6));
    const k = eo(P(t, at, at + 0.35));
    op(b, k);
    tf(b, `scale(${lerp(0.92, 1, k)})`);
  });
  // Sound arcs from the laptop's speaker to the phone.
  const { level } = chirpLevel(t, (e) => e.t > sc.start - 1 && e.t < sc.end);
  drawArcs(a, t, [780, 520], [1395, 540], level, 1);
}

function drawArcs(ctx, t, from, to, level, alpha) {
  if (level <= 0.02 || alpha <= 0) return;
  const [x0, y0] = from;
  const [x1, y1] = to;
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const ang = Math.atan2(y1 - y0, x1 - x0);
  ctx.save();
  ctx.translate(x0, y0);
  ctx.rotate(ang);
  ctx.strokeStyle = "#00e5ff";
  ctx.shadowColor = "rgba(0,229,255,0.9)";
  ctx.shadowBlur = 14;
  for (let i = 0; i < 6; i++) {
    const r = ((t * 260 + i * (dist / 6)) % dist) + 10;
    const fade = Math.sin((r / dist) * Math.PI);
    ctx.globalAlpha = alpha * level * fade * 0.9;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, 0, r, -0.42, 0.42);
    ctx.stroke();
  }
  ctx.restore();
}

function renderHow(t) {
  const { scene, S, E } = tl;
  const sc = scene("how");
  if (t < sc.start - 0.5 || t > sc.end + 0.5) return;
  const root = els.how;
  const code = $(".code", root);
  const s1 = scene("how").sentences[1];
  const frameAt = tl.frameAt();
  const partA = win(t, sc.start - 0.1, S("how", 3, -0.4), 0.5);
  op(code, partA * (1 - 0.94 * eo(P(t, frameAt, frameAt + 0.6))));
  const lines = $$(".ln", code);
  lines.forEach((ln, i) => {
    const at = S("how", 0, 0.3 + i * tl.step("how", 0, lines.length, 0.43, 0.6));
    const k = P(t, at, at + 0.38);
    ln.style.clipPath = `inset(0 ${(1 - k) * 100}% 0 0)`;
    // Compression: each line's size flips to its share of the codec total.
    const c = P(t, S("how", 1, 0.6 + i * 0.12), S("how", 1, 0.9 + i * 0.12));
    const len = Number(ln.dataset.len);
    $(".sz", ln).textContent = `${c > 0 ? Math.round(len * (516 / 873)) : len} B`;
    $(".sz", ln).style.color = c > 0 ? "#00e5ff" : "";
  });
  const comp = P(t, S("how", 1, 0.6), Math.min(S("how", 1, 2.6), frameAt - 0.1));
  $("#h-bytes").textContent = `${Math.round(lerp(873, 516, eio(comp)))} B`;

  const stages = $(".stages", root);
  op(stages, partA);
  const on = t < S("how", 1, 0) ? 0 : t < frameAt ? 1 : t < S("how", 2, -0.1) ? 2 : 3;
  $$(".stage", stages).forEach((s, i) => s.classList.toggle("on", i === on));

  const fd = $(".frame-diag", root);
  const fk = eo(P(t, frameAt + 0.2, frameAt + 0.8));
  op(fd, fk * partA);
  tf(fd, `translateY(${(1 - fk) * 30}px)`);
  op($(".frame-cap", root), fk * partA);
  $$(".fr", root).forEach((f, i) => {
    const k = eo(P(t, frameAt + 0.9 + i * 0.13, frameAt + 1.25 + i * 0.13));
    op(f, k * partA * (1 - P(t, S("how", 2, -0.3), S("how", 2, 0.1))));
    tf(f, `translateY(${(1 - k) * 18}px)`);
  });
  op($(".fstream-cap", root), P(t, frameAt + 1.2, frameAt + 1.8) * partA);
  // Bytes tick through the payload.
  $(".pl", fd).style.background = `linear-gradient(90deg, rgba(0,229,255,0.22) ${eo(P(t, frameAt + 0.5, frameAt + 2.6)) * 100}%, transparent 0)`;

  const chirpT = S("how", 2, 0.15);
  scope($(".scope", root).getContext("2d"), t, chirpT, 3.75, { y: 690, amp: 110, x0: 150, x1: 1110, travel: 1.0, alpha: win(t, chirpT - 0.2, S("how", 3, -0.4), 0.3) });

  const rate = $(".rate", root);
  const rA = S("how", 3, -0.2);
  op(rate, win(t, rA, S("how", 4, -0.4), 0.45));
  tf(rate, `translate(-50%, -50%) scale(${lerp(1.08, 1, eo(P(t, rA, rA + 1.2)))})`);

  const bars = $(".bars", root);
  const bA = S("how", 4, 0);
  op(bars, win(t, bA - 0.1, S("how", 5, -0.4), 0.45));
  const rows = $$(".brow", bars);
  const at = tl.barsAt();
  rows.forEach((r, i) => {
    const fill = $(".fill", r);
    const v = Number(fill.dataset.v);
    const k = eo(P(t, at[i], at[i] + 1.1));
    fill.style.width = `${(v / 3190) * 100 * k}%`;
    $(".val", r).textContent = `${Math.round(v * k).toLocaleString("en-US")} B`;
    op(r, 0.3 + 0.7 * P(t, at[i] - 0.3, at[i]));
  });

  const cmp = $(".cmp", root);
  const cA = S("how", 5, 0);
  op(cmp, win(t, cA - 0.1, sc.end - 0.35, 0.45));
  $$(".card", cmp).forEach((c, i) => {
    const k = eo(P(t, cA + 0.3 + i * 0.8, cA + 0.9 + i * 0.8));
    op(c, k);
    tf(c, `translateY(${(1 - k) * 40}px)`);
    op($(".pct", c), P(t, E("how", 5, 0.2 + i * 0.25), E("how", 5, 0.6 + i * 0.25)));
  });
}

async function renderDemo(t, a) {
  const { scene, S, E } = tl;
  const A = scene("demo").start - 0.6;
  const B = scene("recover").end + 0.5;
  if (t < A || t > B) return;
  const { ct, rate } = mapAnchors(t, demoAnchors());
  await Promise.all([
    setImg($("#img-con"), `../capture/${shotAt(cap.shots.con, ct)}`),
    setImg($("#img-phone"), `../capture/${shotAt(cap.shots.phone, ct)}`),
  ]);
  const cam = camera(t);
  tf($(".stage-wrap", els.stage), `translate(${W / 2 - cam.x * cam.s}px, ${H / 2 - cam.y * cam.s}px) scale(${cam.s})`);
  for (const l of $$(".dev-lbl", els.stage)) op(l, 1 - P(cam.s, 1.03, 1.12));

  // Tap ripple on Register.
  const tap = S("register", 1, 2.2);
  $$(".ripple", els.stage).forEach((r, i) => {
    const k = P(t, tap + i * 0.12, tap + 0.7 + i * 0.12);
    op(r, k > 0 && k < 1 ? 1 - k : 0);
    tf(r, `translate(-50%, -50%) scale(${1 + k * 5})`);
  });

  // Sound between the devices.
  const lv = chirpLevel(t, (e) => e.t > scene("demo").start - 1);
  const lapSpk = cam.apply(1262, 560);
  const phoneMic = cam.apply(1372, 600);
  const visible = t > scene("demo").start && t < scene("recover").end;
  if (visible) {
    if (lv.pan > 0) drawArcs(a, t, phoneMic, lapSpk, lv.level, 0.9);
    else drawArcs(a, t, lapSpk, phoneMic, lv.level, 0.9);
  }

  // Overlays.
  op($(".chip", els.demo), win(t, scene("demo").start + 0.6, scene("demo").end - 0.2, 0.4));
  const speed = $(".speed", els.first);
  const fast = rate > 1.6;
  op(speed, fast && t > scene("first").start && t < scene("first").end ? 1 : 0);
  speed.textContent = `TIME-LAPSE ×${Math.round(rate)}`;
  const chip = (root, i, a0, b0) => {
    const c = $(`.ch${i}`, root);
    const k = win(t, a0, b0, 0.35);
    op(c, k);
    tf(c, `translateX(${(1 - eo(P(t, a0, a0 + 0.4))) * -30}px)`);
  };
  chip(els.first, 0, S("first", 1, 0.6), S("first", 3, -0.2));
  chip(els.first, 1, E("first", 3, -0.1), scene("first").end - 0.1);
  chip(els.register, 0, S("register", 0, 0.2), S("register", 1, 2.0));
  chip(els.register, 1, S("register", 1, 2.5), S("register", 2, 1.2));
  chip(els.register, 2, S("register", 2, 1.4), S("register", 3, -0.15));
  chip(els.register, 3, S("register", 3, 0.0), scene("register").end - 0.1);
  chip(els.patch, 0, S("patch", 0, 0.6), S("patch", 1, 0.2));
  chip(els.patch, 1, S("patch", 1, 0.4), scene("patch").end - 0.1);
  chip(els.recover, 0, S("recover", 1, 1.3), S("recover", 2, 2.1));
  chip(els.recover, 1, S("recover", 2, 2.3), S("recover", 3, 0.8));
  chip(els.recover, 2, S("recover", 3, 1.0), scene("recover").end - 0.2);

  const c3 = $(".cards3", els.recover);
  op(c3, win(t, S("recover", 0, 1.0), scene("recover").end - 0.2, 0.4));
  const states = [
    [S("recover", 1, 0.3), "sent", "ACKED"],
    [S("recover", 1, 1.3), "lost", "LOST"],
    [S("recover", 1, 2.0), "sent", "ACKED"],
  ];
  $$(".c3", c3).forEach((c, i) => {
    let cls = "";
    let st = "WAITING";
    if (t >= states[i][0]) [cls, st] = [states[i][1], states[i][2]];
    if (i === 1 && t >= S("recover", 3, 1.0)) [cls, st] = ["resent", "RESENT"];
    if (i === 1 && t >= S("recover", 3, 2.8)) [cls, st] = ["sent", "ACKED"];
    c.className = `c3 ${cls}`;
    $(".st", c).textContent = st;
    const shake = i === 1 && t > states[1][0] && t < states[1][0] + 0.35 ? Math.sin(t * 90) * 6 : 0;
    tf(c, `translateX(${shake}px)`);
  });
}

function renderProof(t) {
  const { scene, S } = tl;
  const sc = scene("proof");
  if (t < sc.start - 0.5 || t > sc.end + 0.5) return;
  $$(".stat", els.proof).forEach((c, i) => {
    const a0 = S("proof", i, -0.1);
    const k = eo(P(t, a0, a0 + 0.6));
    op(c, k * (1 - 0.0));
    tf(c, `translateY(${(1 - k) * 50}px)`);
    c.style.borderColor = t > a0 && (i === 3 || t < S("proof", i + 1, -0.1)) ? "rgba(0,229,255,0.55)" : "";
    const num = $(".num", c);
    if (num.dataset.to) {
      const v = Number(num.dataset.to) * eo(P(t, a0 + 0.2, a0 + 1.6));
      num.textContent = num.dataset.fmt === "frac" ? `${Math.round(v)}/10` : `${v.toFixed(1)}%`;
    }
  });
}

function renderClose(t) {
  const { scene, S } = tl;
  const sc = scene("close");
  if (t < sc.start - 0.5) return;
  const root = els.close;
  const w = $$(".words div", root);
  const L = S("close", 1, -0.05);
  w.forEach((d, i) => {
    const a0 = S("close", 0, [0.0, 0.85, 1.7][i] - 0.08);
    const k = eo(P(t, a0, a0 + 0.35));
    op(d, k * (1 - eio(P(t, L - 0.35, L - 0.05))));
    tf(d, `translateY(${(1 - k) * 26}px)`);
    d.style.filter = `blur(${(1 - k) * 10}px)`;
  });
  const ec = $(".endcard", root);
  op(ec, P(t, L - 0.05, L));
  drawMark($("svg", ec), t, L);
  const word = $(".word", ec);
  const wk = eo(P(t, L + 0.25, L + 1.3));
  op(word, wk);
  word.style.letterSpacing = `${lerp(0.9, 0.42, wk)}em`;
  [".tag", ".url", ".meta"].forEach((sel, i) => {
    const el = $(sel, ec);
    const k = eo(P(t, L + 0.8 + i * 0.35, L + 1.4 + i * 0.35));
    op(el, k);
    tf(el, `translateY(${(1 - k) * 16}px)`);
  });
}
