# Cicada build spec

Spec v1.1 · Dec 11, 2026 · Lino

This is the working copy of the Cicada build spec (originally a 47-page PDF, v1.0, dated Dec 11, 2026). It has the full text of v1.0, with the gaps found in review fixed in place. Every change is listed under **Amendments** directly below and tagged in the text as `[A1]`, `[A2]` and so on. Where this file and the PDF disagree, this file wins.

---

## Amendments in v1.1

Each fix below was checked against the published packages on Dec 11 (`@openuidev/react-lang` 1.3.0, `@openuidev/lang-core` 1.3.0, `@openuidev/react-ui` 0.20.3, `@openuidev/cli` 0.6.4, `ggwave` 0.4.0, `pako` 3.0.3). The checks ran in Node: example programs went through the real parser, and ggwave encoded and then decoded its own output with no air in between. Section 21 lists the measured results.

| ID | Gap in v1.0 | Fix | Where |
|---|---|---|---|
| A1 | Worry that one transmission per statement is too slow, because each ggwave transmission has a fixed cost | Measured: the fixed cost is about 0.94 s per transmission on AUDIBLE_FAST, plus the 150 ms gap. One statement per frame still fits the budget: the spec's 9-statement, 143 B screen is about 22 s on FAST and 28 s on NORMAL, against a 45 s target. **One statement per frame is kept.** Frame type `0x07 PACK` is reserved, with its layout written down, as a contingency only. Airtime is fixed by the waveform length, so it is computed exactly from `encode()` rather than measured over the air; the spike measures success rates (see A11). | §1, §9, §11, §21 |
| A2 | The `Frame` TypeScript interface disagreed with the header table: `codec: 0 \| 1` although the field has 2 bits, and no `patch` field | `codec: 0 \| 1 \| 2` and `patch: boolean` added | §9 |
| A3 | §7 said "the three tools in section 14", but §14 defines four. Also, `ToolSpec` in lang-core requires both `inputSchema` and `outputSchema` as JSON Schema | Four tools everywhere. Each tool gets a Zod output schema, and both schemas are converted with `z.toJSONSchema()` for the prompt | §7, §14 |
| A4 | Example 2's patch rewrote `root` without `frm`, which would teach the model to delete the form, against the demo and integration test 2. Example 1 used `Input(..., "tel", ...)`, which the real `Input` rejects (`type-mismatch`; allowed values are text, email, password, number, url). The KEEP list left out `Series`, which `BarChart` requires (`extend` throws). Building REMOVE from `toJSONSchema().$defs` throws on `ActionExpression` | Example 2: `root = Stack([hdr, frm, ok, cl])`. Example 1: phone input type `"text"`. KEEP adds `Series`. REMOVE is built from `Object.keys(openuiLibrary.components)`. The import path is `@openuidev/react-ui/genui-lib`. All examples now parse with zero errors, and merging is order-independent | §7 |
| A5 | It wasn't stated when HELLO is sent, how a receiver that starts late learns the session, how `msgId` works for replies and RPC frames, or what the sender does with return traffic while it is transmitting | New subsection "Sessions, message ids and scheduling" | §9, §11, §12 |
| A6 | "Tell", the backup project named by Gates A and C, is not described anywhere | Listed as an open item for the owner. Its scope can't be invented here | §17, Open items |
| A7 | Playwright (integration tests), `fflate` (pako fallback) and a TypeScript script runner were used but not listed in §5 | `@playwright/test` and `tsx` added as dev dependencies. `fflate` removed from the plan, because pako's raw dictionary is verified to work | §5, §19 |
| A8 | ACTION and RPC payloads are JSON, but the codec A dictionary was built only from OpenUI programs | The dictionary gets a JSON section built from recorded ACTION and RPC payloads | §10 |
| A9 | Several API details weren't verified, and some were wrong once checked:<br>• `tools` passed at the top level of `generateSystemPrompt`<br>• prompt examples in `examples` when tools are on<br>• the ggwave protocol loop over `Object.values(gg.ProtocolId)`, which includes a `values` key<br>• ggwave `decode` returns a signed `Int8Array`<br>• ggwave silently accepts payloads over 140 bytes<br>• `pako` 3 has no default export<br>• importing a `.bin` file directly doesn't work in both Node and Vite | Each fixed where it is used:<br>• `tools` goes inside `promptOptions`<br>• examples go in `toolExamples`<br>• the protocol loop filters keys on `GGWAVE_PROTOCOL_`<br>• decode output is read as `Uint8Array`<br>• `FRAME_MAX` is enforced in our code<br>• pako uses named imports<br>• the dictionary ships as a generated TS module | §7, §10, §11, §21 |
| A10 | The demo's dropout moment used "Change the title to Ward 5". That is a one-statement patch, so covering the mic loses the whole patch, and "part of the patch lands" can't happen | The dropout moment uses the three-statement follow-up "Add a field for children under five". The Ward 5 patch is dropped from the script | §14, §18 |
| A11 | Audio facts found while building the Dec 12 spike (Dec 11, Node and headless Chromium): (1) at capture rates other than 48 kHz, ggwave decodes only when fed chunks of `samplesPerFrame × rate / 48000` samples (941 at 44.1 kHz); fixed 1,024-sample chunks decode nothing at 44.1 kHz. (2) A 5th live ggwave instance aborts the whole WebAssembly module, unrecoverably. (3) A decoder in the wrong DSS mode turns almost every frame into scrambled bytes of the right length, and ggwave's error correction accepts them, so only Cicada's CRC-8 stands between them and the parser (about 1 in 256 would pass). (4) With no air at all, ggwave occasionally fails to decode a frame above 60 B (up to 3 in 40); it never returned wrong bytes. | The capture chunk is computed from the context's sample rate. Transports refuse a 5th instance with a normal error. **The DSS mode is fixed per deployment by `CICADA_DSS` [A12] and the receiver runs exactly one decoder in that mode**; only the spike page runs both, and classes the scrambled copies as expected. Spike step 5 now computes airtime from the waveform. Numbers are in `docs/BENCHMARKS.md`. | §11, §21 |
| A12 | The spike chooses four settings (protocol, DSS, volume, `FRAME_MAX`), but `.env.example` had only `CICADA_PROTOCOL` and `CICADA_VOLUME`, listed audible protocols only, and gave DSS and `FRAME_MAX` no home. Also, frames above 60 B sometimes fail even with no air, and listening to more protocols costs reliability (Dec 12, Node) | `.env` gains `CICADA_DSS=on\|off` and `CICADA_FRAME_MAX`, and `CICADA_PROTOCOL` accepts the three ultrasound protocols, the Dec 13 fallback. `pnpm spike:report` prints all four from the over-the-air CSVs. The receiver listens to the band of `CICADA_PROTOCOL` only. Until Gate A, `CICADA_FRAME_MAX` defaults to 60. Simulated Gate A (Dec 12, `docs/BENCHMARKS.md` §3b) set `AUDIBLE_FAST`, DSS on, volume 25, 120 B, with `AUDIBLE_NORMAL`, DSS off, 60 B as the fallback for reverberant rooms | §6, §11, §21 |
| A13 | §12 said "after 3 NACK rounds, stop asking", without saying whether a NACK that is lost, or answered by a resend that is lost, counts as a round. The first link engine counted every NACK and resent each missing statement once; it recovered fully in only 23% of 30%-loss runs (Dec 12, simulated) | A round counts only once it is answered. Unanswered NACKs are repeated, up to 5 in a row. Round *n* resends each missing statement *n* times (at most 3). A sender that hears nothing after END probes with END; one that never saw HELLO_ACK waits out the receiver's longest silence, then resends the whole message (at most 3 times). Any in-session receiver frame confirms the session. Full policy in `docs/PROTOCOL.md`; with it, 99.5% of 30%-loss runs recover fully (M7 bar: 95%). Frame layouts are unchanged | §11, §12 |
| A14 | §1 and A1 estimated the first screen at 9 statements and 143 B codec A, about 22 s. The reference first screen of §7 and the demo (the program `DEMO_REPLAY` sends) measures 14 statements, 873 B minified, 516 B codec A, 629 B on air with HELLO and END: 57 s median on AUDIBLE_FAST with no loss (Dec 12, simulated airtime) | The figures in §1 are corrected. The 45 s target stands until the owner decides otherwise; the §19 risk-table response applies (tighter prompt rules first, PACK only with the owner's approval). The decision and its default are in `docs/PHASES.md`, Phase 5. Measurements in `docs/BENCHMARKS.md` §7 | §1, §19 |
| A15 | §10 "JSON baseline" said to compare OpenUI with Thesys C1 JSON, "deflated with a JSON dictionary built the same way from the same corpus". It did not say whether the JSON is pretty-printed (OpenUI's own sample files are), what a patch's JSON is (C1 has no patch form), or which programs train the C1 dictionary. Built literally, each patch's C1 document is its whole base screen again, and with the stand-in corpus the dictionary memorised the first screen: 327 B "deflated" (Dec 12) | The JSON is measured minified. A patch's JSON is the whole screen after it. The C1 dictionary is built by the same builder, with the whole 8 KB, from the full-screen training programs only. Both HUDs and `pnpm bench` use one implementation (`packages/bench`), so M10 holds by construction and is tested in the browser. Results in `docs/BENCHMARKS.md` §10 | §10, §15 |
| A16 | §12 resends a lost frame as it was, and §13 retries ACTION and RPC_CALL the same way. In a given room the same bytes make the same sound and meet the same echoes and dead spots, so a frame that failed once tends to fail on every identical copy. The simulated Gate D (Dec 12) lost tool-call exchanges this way in 4 of 8 trials, and once an END on all 16 of its copies, while the frames around them got through | No copy repeats the previous one's bytes. Statements, RPC_CALL and RPC_RESULT alternate between codec A and raw, only when the other encoding needs no extra fragment; a receiver holding fragments in one encoding restarts the payload when the other arrives. Control frames (HELLO, HELLO_ACK, END, ACK, NACK, ERROR) carry a copy number in `seq`, which was "otherwise 0" and is read by neither engine. The frame layout is unchanged; it is recorded as an owner decision in `docs/PHASES.md`, Phase 6, with this as the default. With it, the simulated Gate D passed 8 of 8 | §9, §12, §13 |
| A17 | §9 sent HELLO once before a message. The receiver drops every frame of a session it has not adopted, so on a real phone (Dec 13) one missed HELLO cost the whole first screen: the phone heard 410 B, kept none, and never answered | Until synced, the sender repeats HELLO before every 4th statement and before END. The phone shows when it hears frames it cannot use yet. Frame layout unchanged. Simulated first screen: 56 s → 63.5 s. Details in `docs/PROTOCOL.md`, Sessions | §9, §11 |
| A18 | The spec connects one laptop to one phone, by sound only. The owner asked (Dec 14) for many phones at once and for Wi-Fi and Bluetooth as well | Protocol v2: byte 5 of the header is `peer` (0 every phone, 1–254 one phone; a phone's own address on what it sends), HELLO and END carry `phones` so replies spread over random slots, HELLO_ACK carries a 4-byte nonce, and ERROR 0x06 ADDRESS_TAKEN settles two phones on one address. The laptop keeps a roster, waits for every phone it is owed by, resends the union of what they miss, and stops waiting for phones that stay silent; each phone's taps get answers addressed to it, from its own conversation on the server. The laptop's server runs a hub at `/api/link`: phones join it over Wi-Fi (WebSocket) or Bluetooth LE (a GATT peripheral, 20-byte chunks), with the same frames and faster timings. Version 1 frames are no longer read. Details in `docs/PROTOCOL.md`, "Many phones" and "Nearby links"; decisions in `docs/PHASES.md`, Phase 8 | §9, §11, §12, §13, §15 |
| A19 | The simulated Gate D after the audit lost one run: the phone missed all 20 copies of a message's END, though the copy number changed each time, and so never learned how many statements to expect | END may carry one ignored padding byte; the laptop alternates the 7- and 8-byte forms on repeats, which moves every tone. A NACK made without END lists the gaps below the highest statement heard. Details in `docs/PROTOCOL.md`, "Every copy sounds different" | §9 |

**Rule 15 note:** A1 reserves a frame type, A5 defines frame semantics and A10 changes the demo script. A16 gives `seq` a value on control frames without changing the layout; it is an owner decision with a default, like A13. The owner asked for these gaps to be fixed on Dec 11. Any further change to frame layouts or the demo script still needs the owner's approval first.

---

## 1. Mission

Cicada sends an AI-generated, interactive OpenUI interface from a laptop to an offline phone through sound. The phone renders it statement by statement, survives lost packets, and sends user actions back through sound. This document is the complete build brief for the coding agent; build exactly what it describes.

### What Cicada is

- A **sender** (laptop, online) runs the agent. It asks a model for an OpenUI Lang program, validates it, compresses it, and transmits one frame per statement over audio using ggwave.
- A **receiver** (phone browser, airplane mode, installed as an offline PWA) listens, reassembles statements in any order, and renders them with the OpenUI React `Renderer` while the transmission is still arriving.
- Local interaction on the receiver (inputs, selects, toggles, filters) runs on OpenUI `$variables` and transmits **zero bytes**.
- Submits, `@ToAssistant` messages and `Query` / `Mutation` tool calls travel back to the sender as small frames. Follow-up answers come back as edit-mode patches of two or three statements.
- Lost frames are re-requested by sequence number (NACK) and resent individually. The UI shows everything it has received while it waits.

### The one demo it must deliver

A phone in airplane mode receives a flood-relief registration form through sound from a laptop. The form builds on screen as the chirps arrive. The volunteer fills it in locally, submits, and the phone chirps a few bytes back. The laptop replies with a two-statement patch: a confirmation and the nearest clinics. Someone covers the microphone mid-transmission; part of the UI renders, then the missing card fills in after one NACK. A live byte counter shows bytes over the air next to the size of the same UI encoded as JSON.

### Success bar

| Measure | Target |
|---|---|
| First visible UI (root plus heading) on the phone | under 6 seconds after transmission starts |
| Full first screen delivered | under 45 seconds at 1 m in a quiet room |
| Frame success rate at 1 m, quiet room | 95% or better before retransmits |
| Recovery after a deliberate dropout | complete UI within one NACK round |
| Return path (submit to sender) | under 10 seconds |
| Edit-mode patch delivered and merged | under 15 seconds |
| Crashes during a 5-run demo rehearsal | zero |

The timing targets are starting assumptions. ggwave's own documentation states 8–16 bytes per second, so the Dec 12 audio spike (section 17) measures real throughput, and the targets are adjusted to the measured numbers before any other work continues.

**[A1] Estimates from the Dec 11 Node measurements (no air, so treat as best case):**
- **Full first screen** (the example: 9 statements, 143 B codec A, about 22 B per frame including header and CRC): about 22 s on AUDIBLE_FAST, 28 s on NORMAL, 15 s on FASTEST. **[A14] Measured on Dec 12:** the reference first screen is 14 statements, 516 B codec A, 629 B on air with HELLO and END, and takes 57 s on AUDIBLE_FAST with no loss.
- **First visible UI:** two frames (root, hdr) take about 4.5 s on FAST, plus the model's time to its first two statements. This is the tightest target; the priority queue (section 10) and short root and header statements matter here.
- **Return path:** one RPC_CALL of about 55 B takes about 4 s, plus the 1.5 s idle wait, plus RPC_RESULT about 2 s, so roughly 8 s. That is close to the 10 s target; the trimming rules in section 13 keep the result small.

## 2. Hackathon requirements

Cicada enters Burn The Chat (the OpenUI Buildathon) in the **Wildcard** track. Every item in the checklist below must be true before submission.

### Key facts

| Item | Detail |
|---|---|
| Event | Burn The Chat, run by OpenUI (Thesys), credits partner Nebius. Online, free. [burnthechat.com](https://burnthechat.com) |
| Entries open | Dec 8, 9:00 AM PT |
| Entries close | Dec 20 (time of day not stated; treat Dec 19, 11:59 PM PT as the internal deadline) |
| Voting closes | Dec 21 |
| Winners announced | Dec 22 |
| Track | Wildcard: "Put OpenUI somewhere surprising. Web and mobile count." Prize: Apple Vision Pro M5 |
| Wildcard judging | Originality, real demo, audience reaction. Each scored 1–5 |
| Track moves | Judges may move a build to a better-fitting track |
| Hottest Build | Most valid upvotes in any track when voting closes wins a PS5 Pro bundle. One vote per build, no downvotes |
| Team | Solo or team; the team lead submits and receives the prize. No build limit |
| Deployment | Not required |
| Credits | First 150 makers with an accepted build get $100 OpenUI Cloud credits. Nebius gives $50 Token Factory credits via a claim form, plus $50 through the Nebius AI Builder Program |
| OpenUI free plan | 3,000 API calls a month, some models at no token cost |
| Leaderboard | [burnthechat.com/leaderboard](https://burnthechat.com/leaderboard) |
| Discord | [discord.com/invite/Pbv5PsqUSv](https://discord.com/invite/Pbv5PsqUSv) |

### Submission checklist

- [ ] Build saved on the Burn The Chat site ("Join buildathon", requires JavaScript)
- [ ] Public post live on X (and optionally LinkedIn) tagging @openuidev, with the project link. The post proves authorship and enters Hottest Build
- [ ] Name: Cicada
- [ ] One-line description (draft: "AI interfaces that travel over sound to phones with no internet, built on OpenUI Lang")
- [ ] Track: Wildcard
- [ ] Public repo link (GitHub), MIT license
- [ ] Demo video of about one minute
- [ ] Wildcard requirement: the video shows OpenUI running on a real surface, here a physical phone in airplane mode receiving through sound
- [ ] Optional: a try-it link to the deployed sender and receiver
- [ ] Submitted once, with the final demo. Edits are allowed until Dec 20, but a new track, repo or package link, or demo needs a new post and a new review

### Rules that shape the build

- The rules live in a "Rules" panel on the site that could not be read during research. On day one, read it in a browser and ask in Discord whether winners in Nigeria are eligible for the physical prizes.
- OpenUI must be the core of the build, not decoration. Cicada uses OpenUI Lang, `@openuidev/lang-core`, `@openuidev/react-lang` and the OpenUI component library on both ends.
- Any LLM is allowed. Cicada uses Nebius Token Factory, which also matches the credits partner.
- The post must stay live through voting (Dec 21). Do not delete or edit it into a different project.

## 3. Scope

The MVP is sound only, laptop to one phone and back. Everything else is stretch or out of scope, and stretch work starts only after every MVP acceptance test in section 16 passes.

### MVP (must ship)

| ID | Feature | Done when |
|---|---|---|
| M1 | Audio link: ggwave send and receive in the browser, both directions | 120-byte binary frames cross 1 m at 95% success; all 256 byte values round-trip |
| M2 | Agent server: Nebius model, system prompt from the library spec, streaming, edit mode | A prompt returns a valid OpenUI Lang program; a follow-up returns a patch |
| M3 | Statement splitter and validator on the sender | Each completed statement is parsed and validated before it is queued |
| M4 | Wire protocol v1: frame types, header, CRC, fragmentation | Spec in `docs/PROTOCOL.md`; unit tests pass |
| M5 | Codec A: minify plus raw deflate with a shared preset dictionary | Round-trip tests pass on the frozen corpus; bytes logged per frame |
| M6 | Receiver reassembly and progressive render | UI renders during transmission with frames in any order |
| M7 | NACK and selective retransmit | Simulated 30% loss recovers to a complete UI |
| M8 | Return path: action events with form state, `Query` / `Mutation` RPC | Submit reaches the sender; tool result returns and renders |
| M9 | Edit-mode patches merged with `mergeStatements` | Follow-up patch of 2–3 statements updates the receiver UI |
| M10 | Byte HUD: bytes over air versus same UI as JSON, raw and deflated | Numbers shown live on both screens |
| M11 | Receiver as installable offline PWA | Loads and works in airplane mode after first install |
| M12 | Loopback transport with loss, reorder and duplication | Used by tests and by the demo's "simulate loss" control |

### Stretch (only after all MVP tests pass, in this order)

1. **S1: Codec B**, a token codec that maps component names, built-in functions and identifiers to single bytes. The encoder picks A or B per frame, whichever is smaller.
2. **S2: SMS transport.** A minimal Android app whose WebView hosts the same receiver PWA and forwards incoming SMS text (base91-encoded frames) through a JavaScript bridge. Sending goes through an SMS API.
3. **S3: Spectrogram visual** of the live audio on both screens.
4. **S4: Ultrasound mode** toggle for quiet transfer.

### Out of scope (do not build)

- LoRa or Meshtastic hardware support
- Native renderers (the SwiftUI and Compose renderers exist but are not needed)
- User accounts, authentication, multi-user sessions, or more than one receiver
- Encryption (mention it in the README roadmap only)
- A general chat interface or chat history UI
- Marketing landing page beyond the README and one docs page
- iOS Safari support (test on Android Chrome; mention iOS as roadmap)

## 4. Architecture

Cicada has three runtime parts: an agent server, a sender console in the laptop browser, and a receiver PWA on the phone. The two browsers talk only through a `Transport`, so audio, loopback and SMS are interchangeable.

```
 LAPTOP (online)                                                PHONE (airplane mode)
 ┌──────────────────────────┐  SSE   ┌──────────────────────────┐        ┌──────────────────────────┐
 │ Agent server (Node/Hono) │ ─────▶ │ Sender console (React)   │        │ Receiver PWA (React)     │
 │  - Nebius Token Factory  │        │  - statement splitter    │        │  - frame decoder         │
 │  - generateSystemPrompt  │ ◀───── │  - validator (lang-core) │        │  - reassembly + NACK     │
 │  - tools (register, ...) │  HTTP  │  - frame queue + codec   │        │  - codec decode          │
 │  - conversation state    │        │  - retransmit store      │        │  - OpenUI Renderer       │
 └──────────────────────────┘        │  - mirror Renderer + HUD │        │  - RPC toolProvider      │
                                     │  - AudioTransport        │        │  - AudioTransport        │
                                     └────────────┬─────────────┘        └────────────┬─────────────┘
                                                  │   speaker → air → microphone (ggwave)   │
                                                  └─────────────────────────────────────────┘
                                          STMT / END frames →        ← NACK / ACTION / RPC frames
```

### Forward path (sender to receiver)

1. The operator types a prompt in the sender console. The console calls `POST /api/turn` on the agent server.
2. The server builds the system prompt with `generateSystemPrompt` (tools on, bindings on, edit mode on for follow-ups) and streams the model output back over SSE.
3. The console's splitter emits each statement as soon as its line is complete, strips any code fences, and validates it with lang-core's parser against the library schema.
4. A valid statement is minified, compressed by the codec, wrapped in one or more `STMT` frames, and queued with a priority (section 10). Invalid statements trigger one correction request to the model and are never transmitted.
5. The `AudioTransport` plays frames one after another through ggwave. When generation ends, an `END` frame carries the total statement count and a program hash.
6. The receiver decodes each frame, checks the CRC, decompresses, stores the statement by sequence number, and re-renders the joined source with `isStreaming` on.
7. After `END`, the receiver sends `ACK` if complete, or `NACK` with a missing-sequence bitmap. The sender resends only those frames.

### Return path (receiver to sender)

1. Local interactions update `$variables` in the receiver's Renderer. Nothing is sent.
2. `@ToAssistant` and custom actions arrive at `onAction`. The receiver encodes the event (message, context, form state) into an `ACTION` frame.
3. `Query` and `Mutation` calls go to a custom `toolProvider` that encodes them as `RPC_CALL` frames and returns a promise. The sender executes the tool through the server and answers with `RPC_RESULT`.
4. An `ACTION` becomes a new user turn on the server. The model answers in edit mode, and the patch goes back through the forward path as a new message with `mode = patch`.

### State ownership

| State | Owner | Notes |
|---|---|---|
| Conversation history | Agent server | Assistant turns stored as plain program text, never with `]]>openui:` markers |
| Current program (merged) | Sender and receiver, independently | Both apply `mergeStatements(previous, patch)` after a patch completes |
| `$variables` and form state | Receiver | Sent only inside `ACTION` frames |
| Session byte | Sender picks; receiver adopts and persists | See "Sessions, message ids and scheduling" in section 9 [A5] |
| Retransmit store | Sender | All frames of the last 5 messages, keyed by message id and sequence |
| Tool data | Agent server | In-memory store seeded at startup (section 14) |

## 5. Stack, SDKs, APIs and accounts

Everything is TypeScript on Node 20 or later, in a pnpm monorepo. Before writing code against any library below, the agent reads the installed package's type definitions in `node_modules`; where this spec and the types disagree, the types win and the spec gets a note.

### Packages

Versions checked on Dec 11 are in brackets. Pin these, or newer patch releases, in the monorepo.

| Package | Used for | Where |
|---|---|---|
| `@openuidev/react-lang` [1.3.0] | `Renderer`, `createLibrary`, `defineComponent`, `mergeStatements`, `buildMessage`, `parseMessage`, `createParser`, `createStreamingParser` | receiver, sender |
| `@openuidev/react-ui` [0.20.3] | `openuiLibrary` from **`@openuidev/react-ui/genui-lib`** (Stack, Card, Form, Input, Select, Button, Table, BarChart, Callout and more). Styles from `@openuidev/react-ui/components.css` [A4] | library package |
| `@openuidev/lang-core` [1.3.0] | `generateSystemPrompt` (no React dependency) | agent server |
| `@openuidev/cli` [0.6.4] | `openui generate` to emit the system prompt and `.spec.json` | build script |
| `zod` | Component and tool schemas; import from `"zod/v4"` as OpenUI recommends. `z.toJSONSchema()` for tool schemas [A3] | all |
| `ggwave` [0.4.0] | Data over sound (WebAssembly, Emscripten bindings) | transport-audio |
| `pako` [3.0.3] | `deflateRaw` / `inflateRaw` with a preset `dictionary`. Named imports only; v3 has no default export [A9] | protocol |
| `openai` | OpenAI-compatible client pointed at Nebius Token Factory | agent server |
| `hono`, `@hono/node-server` | HTTP and SSE routes | agent server |
| `vite`, `@vitejs/plugin-react` | Dev server and builds | sender, receiver |
| `@vitejs/plugin-basic-ssl` | HTTPS on the LAN; browsers require a secure origin for the microphone | sender, receiver |
| `vite-plugin-pwa` | Service worker precache so the receiver works offline | receiver |
| `vitest`, `fast-check` | Unit and property tests | all packages |
| `@playwright/test` (dev) [A7] | Integration tests 1–3 (section 16). Use Chromium; in environments with a preinstalled browser, do not run `playwright install` | repo root |
| `tsx` (dev) [A7] | Runs `scripts/*.ts` (`build-dict.ts`, `bench.ts`) | repo root |

Scaffold reference: `npx @openuidev/cli@latest create` creates a working OpenUI app (Next.js). Use it once in a scratch folder to copy known-good versions of React, the OpenUI packages and Zod into the monorepo. The agent skill installs with `npx skills add thesysdev/skills`.

### Model: Nebius Token Factory

- OpenAI-compatible API at `https://api.tokenfactory.nebius.com/v1`, with `Authorization: Bearer $NEBIUS_API_KEY`.
- Sign up at [tokenfactory.nebius.com](https://tokenfactory.nebius.com), create a key, and claim the hackathon credits through the claim form linked from the Burn The Chat page.
- Model choice is made on Dec 12 from `GET /v1/models`. Benchmark three candidates (for example `deepseek-ai/DeepSeek-V3` and `meta-llama/Llama-3.3-70B-Instruct`, plus one Qwen instruct model) on the 10 prompts in section 14. Pick the one with the fewest parser errors, then the fewest output tokens.
- Use streaming chat completions (`stream: true`), `temperature: 0.2`.

```ts
import OpenAI from "openai";
export const nebius = new OpenAI({
  baseURL: process.env.NEBIUS_BASE_URL ?? "https://api.tokenfactory.nebius.com/v1",
  apiKey: process.env.NEBIUS_API_KEY!,
});
```

Fallback model path: OpenUI Gateway at `https://api.thesys.dev/v1` with `THESYS_API_KEY` (create it with `npx @openuidev/cli generate-api-key`). Gateway repairs output while streaming, but it builds its own prompt and drops `editMode`, `toolCalls` and `bindings`. Use it only for first screens if Nebius output is unreliable.

### OpenUI APIs used

Verified against the installed types on Dec 11 [A9]:

```ts
// Backend prompt (lang-core)
import { generateSystemPrompt, type LibrarySpec } from "@openuidev/lang-core";
const system = generateSystemPrompt({
  library: librarySpec as LibrarySpec,            // from system-prompt.spec.json
  promptOptions: {                                // SystemPromptOptions
    ...promptOptions,
    editMode: false,                              // true for follow-up turns
    tools: TOOL_SPECS,                            // ToolSpec[]: enables Query()/Mutation()/@Run and $variable bindings
  },
});

// Parsing (sender validation, receiver diagnostics)
import { createParser, createStreamingParser, mergeStatements } from "@openuidev/react-lang";
const parser = createParser(library.toJSONSchema(), library.root);
const result = parser.parse(source);              // ParseResult: meta.errors, meta.unresolved, meta.orphaned, ...
const stream = createStreamingParser(library.toJSONSchema(), library.root);
stream.push(chunk);                               // push(chunk, complete?) returns ParseResult
const merged = mergeStatements(previousProgram, patchProgram);  // (existing, patch, rootId?)
```

The React `Renderer` props Cicada uses are `response`, `library`, `isStreaming`, `onAction`, `onStateUpdate`, `initialState`, `toolProvider`, `onError` and `onParseResult`. `toolProvider` accepts a function map `{ tool_name: async (args) => result }`. Error codes include `unknown-component`, `missing-required`, `null-required`, `excess-args`, `type-mismatch`, `unknown-function`, `no-root`, `parse-failed`, `tool-not-found` and `tool-error`. Errors with `severity: "warning"` still render.

### ggwave (JavaScript)

- `npm install ggwave`. The default export is a factory that resolves to the API: `getDefaultParameters`, `init`, `encode`, `decode`, `rxToggleProtocol`, `txToggleProtocol`, `disableLog`, the `ProtocolId` enum object, and the `GGWAVE_OPERATING_MODE_*` constants.
- Protocols: `GGWAVE_PROTOCOL_AUDIBLE_NORMAL`, `_FAST`, `_FASTEST`, plus ultrasound and DT variants. Audible protocols start at FFT bin 40 and carry 3 bytes per transmission chunk; Normal, Fast and Fastest use 9, 6 and 3 frames per chunk.
- Limits from the header: a variable-length payload is at most **140 bytes** per transmission (`kMaxLengthVariable`). The default sample rate is 48,000 Hz with 1,024 samples per frame. Default volume is 10; keep it at or below 50. **[A9] `encode` does not throw on longer input. Cicada's frame encoder must refuse anything over `FRAME_MAX` itself.**
- Reed-Solomon error correction is built in; a corrupted transmission usually fails to decode rather than decoding wrongly. Cicada still adds a CRC.
- `encode` and `decode` accept binary data as a `Uint8Array` or `Int8Array` through the Emscripten bindings. Both return a typed-array view into WebAssembly memory that the next call overwrites, so **copy the result immediately** with `.slice()`. **[A9] `decode` returns a signed `Int8Array`. Read it as bytes with `new Uint8Array(out.buffer, out.byteOffset, out.length)` after the slice, never by comparing signed values.**
- The waveform is 32-bit float samples packed as bytes. Convert with `new Float32Array(int8.buffer, int8.byteOffset, int8.byteLength / 4)` for playback, and the reverse for capture.
- **[A9]** `ProtocolId` entries are enum objects (each has `.value`), and the object also has a `values` key. Iterate only over keys that start with `GGWAVE_PROTOCOL_` (section 11).

### Accounts to create on Dec 12

| Account | Why | Env var |
|---|---|---|
| Nebius Token Factory | Model calls; claim $50 credits | `NEBIUS_API_KEY`, `NEBIUS_BASE_URL`, `NEBIUS_MODEL` |
| Thesys / OpenUI (optional) | Gateway fallback | `THESYS_API_KEY` |
| Burn The Chat | Register and save the build | none |
| OpenUI Discord | Eligibility question, progress posts | none |
| GitHub | Public MIT repo | none |
| Vercel or Netlify | HTTPS hosting for sender and receiver (optional but makes phone testing easier) | none |
| X | Mandatory public post | none |

## 6. Repo layout and conventions

One pnpm workspace with three apps and five packages. The protocol package has no browser or React dependency, so it runs in Node tests.

```
cicada/
├─ apps/
│  ├─ server/              # Node 20, Hono: /api/turn (SSE), /api/tool, /api/health
│  │  └─ src/{index.ts, model.ts, prompt.ts, tools.ts, store.ts, history.ts}
│  ├─ sender/              # Vite + React: laptop console
│  │  └─ src/{App.tsx, splitter.ts, queue.ts, session.ts, hud/, mirror/}
│  └─ receiver/            # Vite + React PWA: phone
│     └─ src/{App.tsx, reassembly.ts, rpc.ts, actions.ts, hud/}
├─ packages/
│  ├─ library/             # cicadaLibrary, promptOptions, generated spec + prompt
│  │  └─ src/{library.ts, promptOptions.ts}  generated/{system-prompt.txt, system-prompt.spec.json}
│  ├─ protocol/            # frames, CRC-8, varint, codec A/B, dictionary, fragmentation
│  │  └─ src/{frames.ts, crc8.ts, varint.ts, codecA.ts, codecB.ts, dict.ts, split.ts, minify.ts}
│  │     src/dict.generated.ts                   # [A9] dictionary bytes as a TS module
│  │     dict/{dict-v1.bin, dict-v1.sha256}
│  ├─ transport/           # Transport interface, LoopbackTransport, BroadcastChannelTransport
│  ├─ transport-audio/     # ggwave wrapper, mic capture (AudioWorklet), playback queue, half-duplex
│  └─ bench/               # JSON baseline (port of OpenUI's C1 converter), byte reports
├─ corpus/                 # frozen sample programs used for the dictionary and tests
│  ├─ programs/*.oui
│  ├─ json/*.json          # [A8] recorded ACTION / RPC payloads for the dictionary's JSON section
│  └─ replay/*.oui         # recorded model outputs for DEMO_REPLAY
├─ docs/{SPEC.md, PROTOCOL.md, BENCHMARKS.md, DEMO.md}
├─ scripts/{build-dict.ts, gen-spec.sh, bench.ts, audio-spike.html}
├─ .env.example
└─ README.md
```

### Conventions

- TypeScript `strict: true`, ES modules, no `any` in the protocol package.
- Every byte layout lives in `packages/protocol` and is documented in `docs/PROTOCOL.md`. If code and the doc differ, fix both in the same commit.
- The library package is the single source of truth for components. Sender, receiver and server import it; nothing redefines a component.
- `pnpm gen` regenerates the spec and prompt with `openui generate packages/library/src/library.ts --out packages/library/generated/system-prompt.txt`. The CLI writes the `.spec.json` file alongside and auto-detects the `promptOptions` export. Run it whenever the library changes, then rebuild the dictionary.
- Logging: every frame sent or received logs `{dir, type, msgId, seq, frag, bytes, ms}` to the console and to the HUD's log panel.
- Scripts: `pnpm dev` (all apps, HTTPS on the LAN), `pnpm test`, `pnpm bench`, `pnpm gen`, `pnpm dict`.
- Commits are small, one feature or fix each, with the milestone ID in the message (for example `M7: NACK bitmap`).

### .env.example

```
NEBIUS_API_KEY=
NEBIUS_BASE_URL=https://api.tokenfactory.nebius.com/v1
NEBIUS_MODEL=           # chosen on Dec 12
THESYS_API_KEY=         # optional Gateway fallback
PORT=8787
CICADA_PROTOCOL=AUDIBLE_FAST   # AUDIBLE_NORMAL | AUDIBLE_FAST | AUDIBLE_FASTEST, or ULTRASOUND_* [A12]; set from the spike
CICADA_DSS=on                  # on | off, both ends must match [A11, A12]
CICADA_VOLUME=25
CICADA_FRAME_MAX=120           # bytes per frame, at most 140; set from the spike [A12]
# Values above are the simulated Gate A result (Dec 12); echoey room: CICADA_PROTOCOL=ULTRASOUND_NORMAL [Phase 4]
```

## 7. Component library and system prompt

Cicada uses OpenUI's built-in `openuiLibrary`, trimmed to the components a phone form needs, and a prompt that tells the model every byte costs airtime. A smaller library means a shorter prompt, fewer model mistakes and a better compression dictionary.

### cicadaLibrary

```ts
// packages/library/src/library.ts
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";   // [A4] subpath export

const KEEP = new Set([
  "Stack", "Card", "CardHeader", "TextContent", "Callout",
  "Form", "FormControl", "Input", "Select", "SelectItem",
  "Button", "Buttons", "Table", "Col", "BarChart", "Series", "Tabs", "TabItem",   // [A4] + Series
]);
// [A4] Build REMOVE from the library's registered components, not from toJSONSchema().$defs:
// $defs also lists helper types such as ActionExpression, and extend() throws on those.
const REMOVE = Object.keys(openuiLibrary.components).filter((n) => !KEEP.has(n));
export const library = openuiLibrary.extend({ components: { remove: REMOVE } });
export { promptOptions } from "./promptOptions";
```

- Create the library once at module scope; a new library per render makes the `Renderer` re-parse from scratch.
- All 18 KEEP names exist in react-ui 0.20.3 (checked Dec 11). `Series` must stay, because it is the only type allowed in `BarChart.series`; `extend` throws if it is removed. If a KEEP name is missing in a later version, drop it and note it in the README. Do not invent components.
- The receiver, the sender's mirror view and the server all import this same `library`. Its version and a SHA-256 of its JSON Schema form the **library hash** sent in the `HELLO` frame.

Signatures of the trimmed library (react-ui 0.20.3) that the prompt and examples rely on:

```
CardHeader(title?: string, subtitle?: string)
Callout(variant: "info"|"warning"|"error"|"success"|"neutral", title: string, description: string, visible?: $binding<boolean>)
Table(columns: Col[])
Col(label: string, data: any, type?: "string"|"number"|"action")
Form(name: string, buttons: Buttons, fields?: FormControl[])
FormControl(label: string, input: Input | Select, hint?: string)
Input(name: string, placeholder?: string, type?: "text"|"email"|"password"|"number"|"url", rules?: {...}, value?: $binding<string>)
Select(name: string, items: SelectItem[], placeholder?: string, rules?: {...}, value?: $binding<string>, size?: "small"|"medium"|"large")
SelectItem(value: string, label: string)
Button(label: string, action?: ActionExpression, variant?: "primary"|"secondary"|"tertiary", type?: "normal"|"destructive", size?: ...)
Buttons(buttons: Button[], direction?: "row"|"column")
Stack(children: any[], direction?, gap?, align?, justify?, wrap?)
BarChart(labels: string[], series: Series[], variant?, xLabel?, yLabel?, height?)
Series(category: string, values: number[])
```

### Prompt options

```ts
// packages/library/src/promptOptions.ts
import type { PromptOptions } from "@openuidev/lang-core";
export const promptOptions: PromptOptions = {
  preamble: `You design interfaces for a phone that receives them over a slow audio link
(about 10 bytes per second). Every character costs airtime. Be brief and useful.`,
  additionalRules: [
    "Write root first, then layout statements, then form controls, then data arrays last.",
    "Use short statement names of 2 to 6 characters (hdr, frm, fName, btns).",
    "Keep labels under 4 words. No decorative or explanatory text.",
    "A first screen has at most 12 statements, not counting $variable lines. Tables show at most 5 rows.",  // [audit A10]
    "Bind every input to a $variable so the phone can react without asking you again.",
    "Use Query and Mutation with the provided tools. Never invent tool names.",
    "In edit mode, output only the statements that change or are new.",
  ],
  // [A9] Cicada always passes tools, and with tools present the prompt uses toolExamples
  // (PromptOptions: "Takes priority over examples"). Both examples below use Mutation/Query.
  toolExamples: [/* the two programs below, as strings */],
};
```

The field names `preamble`, `additionalRules`, `examples`, `toolExamples`, `tools`, `editMode`, `inlineMode`, `toolCalls`, `bindings` and `builtinFunctions` are confirmed in `PromptOptions` (lang-core 1.3.0). The CLI picks up an export named `promptOptions` automatically.

### Example 1: first screen

Parses with zero errors against the trimmed library (checked Dec 11) [A4]:

```
root = Stack([hdr, frm, ok])
hdr = CardHeader("Register household", "Flood relief, Ward 4")
$nm = ""
$ph = ""
$sz = "1"
$nd = "food"
frm = Form("reg", btns, [fNm, fPh, fSz, fNd])
fNm = FormControl("Head of household", Input("nm", "Full name", "text", {required: true}, $nm))
fPh = FormControl("Phone", Input("ph", "080", "text", null, $ph))
fSz = FormControl("People", Select("sz", [SelectItem("1", "1"), SelectItem("3", "2-4"), SelectItem("5", "5+")], null, null, $sz))
fNd = FormControl("Urgent need", Select("nd", [SelectItem("food", "Food"), SelectItem("water", "Water"), SelectItem("med", "Medical"), SelectItem("shelter", "Shelter")], null, null, $nd))
reg = Mutation("register_household", {name: $nm, phone: $ph, size: $sz, need: $nd})
btns = Buttons([Button("Register", Action([@Run(reg), @ToAssistant("Registered household", {need: $nd})]), "primary")])
ok = reg.status == "success" ? Callout("success", "Registered", "Packs: " + ($sz == "5" ? "3" : $sz == "3" ? "2" : "1")) : null
```

`fPh` uses type `"text"` because `Input` has no `"tel"` type [A4].

### Example 2: edit-mode patch after the action

`root` keeps `frm`, so the form stays on screen with its typed values [A4]. Merged onto Example 1, the result parses with zero errors, and it renders the same whatever order the patch statements arrive in (checked Dec 11). `mergeStatements` appends new statements in patch order, so the merged *text* can differ; compare parse results, not strings.

```
root = Stack([hdr, frm, ok, cl])
cq = Query("list_clinics", {need: $nd}, {rows: []})
cl = Table([Col("Clinic", cq.rows.name), Col("km", cq.rows.km, "number")])
```

### Building the prompt

| Turn | Options |
|---|---|
| First turn | `generateSystemPrompt({ library: spec, promptOptions: { ...promptOptions, editMode: false, tools: TOOL_SPECS } })` |
| Follow-up turns | Same, with `editMode: true`; the request includes the full conversation and the current merged program as the previous assistant turn |

`TOOL_SPECS` lists the **four** tools in section 14 [A3] as `ToolSpec` objects: `{ name, description, inputSchema, outputSchema, annotations? }`. Both schemas are JSON Schema produced with `z.toJSONSchema()` from the Zod schemas in section 14; `outputSchema` is required by the type. `register_household` carries `annotations: { destructiveHint: false }`, and the three read tools carry `readOnlyHint: true`. Passing tools inside `promptOptions` turns on `toolCalls`, which turns on `bindings`. Do not enable `inlineMode`: the receiver expects raw OpenUI Lang, not prose with fences.

## 8. Agent server

The server is a small Hono app that owns the model call, the conversation and the tools. It never touches audio; the sender console calls it over HTTP.

### Routes

| Route | Request | Response |
|---|---|---|
| `POST /api/turn` | `{ sessionId, user: { text } }` or `{ sessionId, action: { message, context, formState } }` | SSE stream: `delta { text }`, then `done { program, mode: "full" or "patch", tokensIn, tokensOut, ms }`, or `error { code, message }` |
| `POST /api/fix` | `{ sessionId, statement, errors: OpenUIError[] }` | `{ statements: string }` (corrected line or lines) |
| `POST /api/tool` | `{ name, args, callKey }` | `{ ok: true, data }` or `{ ok: false, error }` |
| `GET /api/health` | none | `{ ok, model, libraryHash, dictHash }` |
| `POST /api/reset` | `{ sessionId }` | Clears history and the current program |

`callKey` on `/api/tool` is `"<session>:<msgId>:<callId>"`, from the RPC_CALL frame. The server keeps the result per `callKey`, so a repeated call returns the stored result and never runs the tool twice (section 13).

CORS allows the sender origin. The receiver never calls the server; it is offline.

### Turn handling

1. Load the session: message history and the current merged program (empty on the first turn).
2. Mode is `full` when the current program is empty, otherwise `patch`. Build the system prompt with `editMode` set to match (section 7).
3. For an action, the user turn is plain text: `User clicked: "<message>". Form: <formState JSON>. Context: <context JSON>.` Never include `]]>openui:` markers in anything sent to the model.
4. Call Nebius with `stream: true`, and forward each token chunk as an SSE `delta`.
5. On completion, clean the text: remove code fences, drop lines that don't match `^\$?[A-Za-z_][A-Za-z0-9_]*\s*=`, trim whitespace.
6. For `patch`, compute `merged = mergeStatements(current, cleaned)`. Store `merged` as the new current program, and store `cleaned` as the assistant turn.
7. Send `done` with token counts and timing. Log them for the benchmark.

### Correction loop

The sender validates each statement before transmitting. On parser errors other than warnings, it calls `/api/fix` once with the statement and the structured errors (codes such as `unknown-component`, `missing-required`, `type-mismatch`). The server asks the model for a corrected version of that statement only. If the fix still fails validation, the statement is dropped and logged; the UI renders without it, which is how OpenUI handles invalid statements anyway.

### Replay mode

`DEMO_REPLAY=1` makes `/api/turn` stream recorded outputs from `corpus/replay/*.oui` at a realistic token rate instead of calling the model. Use it for rehearsals, tests, and as the fallback if venue internet fails. Record the replay files from real Nebius runs on Dec 18.

### Errors and limits

- Model timeout: 30 seconds to first token, 90 seconds total. Return an SSE `error` with code `model_timeout`.
- Rate limit or 5xx from Nebius: retry once after 2 seconds, then return `model_unavailable`.
- Output cap: `max_tokens: 900` for full turns, `300` for patches. A first screen should be far below this.
- Keep the API key server-side only. Never ship it to either browser.

## 9. Wire protocol v1

Every transmission is one frame of at most `FRAME_MAX` bytes: a 6-byte header (5 bytes in version 1; version 2 added the `peer` byte [A18]), a payload, and a 1-byte CRC. `docs/PROTOCOL.md` is the byte-level reference. `FRAME_MAX` is 140 for audio (ggwave's variable-length limit) and is lowered if the Dec 12 spike shows smaller frames decode more reliably. The frame encoder rejects any frame longer than `FRAME_MAX`, because ggwave does not [A9].

### Frame layout

| Byte | Bits | Field | Meaning |
|---|---|---|---|
| 0 | 7–6 | `ver` | Protocol version, `01` for v1 |
| 0 | 5 | `dir` | 0 = sender to receiver, 1 = receiver to sender. Each side drops frames with its own `dir`, which filters out its own echo |
| 0 | 4–0 | `type` | Frame type (table below) |
| 1 | 7–0 | `session` | Random byte chosen by the sender at session start. Frames from another session are dropped (see Sessions below) |
| 2 | 7–0 | `msgId` | Message number. See Sessions below for which side assigns it [A5] |
| 3 | 7–0 | `seq` | Statement index for `STMT`, call id for RPC frames, otherwise 0 **[A16]** on the first copy, then a copy number, ignored by the receiver |
| 4 | 3–0 | `frag` | Fragment index 0–15 |
| 4 | 4 | `last` | 1 on the final fragment of this `seq` |
| 4 | 6–5 | `codec` | 00 = raw, 01 = codec A, 10 = codec B (stretch), 11 = reserved |
| 4 | 7 | `patch` | 1 if this message is an edit-mode patch. Set on every frame of the message so the receiver knows before END |
| 5 … n−2 | | `payload` | Up to `FRAME_MAX − 6` bytes |
| n−1 | | `crc` | CRC-8 (polynomial 0x07, init 0x00, no reflection, no final XOR) over bytes 0 to n−2 |

### Frame types

| Code | Name | Direction | Payload |
|---|---|---|---|
| 0x01 | `HELLO` | S→R | `libHash[4]`, `dictId[1]`, `dictHash[4]`, `protocolId[1]`, `frameMax[1]` |
| 0x02 | `HELLO_ACK` | R→S | Same fields echoed, plus `ok[1]` (0 = mismatch) |
| 0x03 | `STMT` | S→R | Codec output for one statement, or one fragment of it |
| 0x04 | `END` | S→R | `count[1]` statements in this message, `mode[1]` (0 full, 1 patch), `programHash[4]` |
| 0x05 | `ACK` | both | Empty. Confirms `msgId` complete |
| 0x06 | `NACK` | R→S | Bitmap of missing `seq` values, `ceil(count / 8)` bytes, bit i set = statement i missing. Empty bitmap = "resend END" |
| 0x07 | `PACK` | S→R | **Reserved, not implemented in v1** [A1]. See "Contingency: PACK" below |
| 0x10 | `ACTION` | R→S | Codec A compressed JSON `{ t, m, c, f }`: event type, message, context, form state |
| 0x11 | `RPC_CALL` | R→S | Codec A compressed JSON `{ n, a }`: tool name, arguments. `seq` = call id |
| 0x12 | `RPC_RESULT` | S→R | Codec A compressed JSON `{ ok, d }` or `{ ok, e }`. `seq` = call id. May fragment |
| 0x1F | `ERROR` | both | `code[1]`, then short UTF-8 text |

`programHash` is the first 4 bytes of SHA-256 over the statements joined with `\n` in `seq` order, after minification. The receiver computes the same hash after reassembly; a mismatch means a decoding bug, logged as `ERROR 0x03`.

### Rules

- **Idempotent.** A frame is identified by `(session, dir, type, msgId, seq, frag)`. Duplicates are ignored.
- **Order-free.** Statements may arrive in any order and are rendered as they arrive. Fragments of one statement are joined only when all fragments up to the one marked `last` are present.
- **Statement size.** A statement's compressed bytes are split into fragments of `FRAME_MAX − 6`. More than 16 fragments is an error; the prompt rules keep statements short.
- **Completion.** After `END`, the receiver waits 1.5 seconds of silence, then sends `ACK` if every `seq` below `count` is complete, or `NACK` with the bitmap. The sender resends whole statements (all their fragments), then a fresh `END`. Maximum 3 NACK rounds per message.
- **Lost END.** If statements arrive but no `END` follows within 8 seconds of the last frame, the receiver sends `NACK` with an empty bitmap, which asks the sender to resend `END`.
- **Return reliability.** `ACTION` and `RPC_CALL` are confirmed with `ACK` (same `msgId`). The receiver retries up to 3 times, 5 seconds apart. `RPC_RESULT` is its own confirmation of `RPC_CALL`.
- **Error codes.** `0x01` library mismatch, `0x02` dictionary mismatch, `0x03` program hash mismatch, `0x04` statement too large, `0x05` unknown tool.

### Sessions, message ids and scheduling [A5]

**Session and HELLO**

- The sender picks a random non-zero `session` byte when the console starts and again on Reset.
- Before each new message, the sender transmits `HELLO` (`msgId` 0, `seq` 0) until it has received a `HELLO_ACK` with `ok = 1` for the current session. After that, HELLO is not repeated. A late-starting receiver still syncs on the next message.
- A receiver with no session accepts only `HELLO`. It replies `HELLO_ACK`, adopting the session if `ok = 1`.
- A `HELLO` with a session different from the current one means the sender was reset. The receiver drops its inbound messages and base program, adopts the new session, and shows "New session".
- The receiver persists the session byte together with the base program (section 12). After a reload it keeps accepting frames without a new HELLO.
- On `HELLO_ACK ok = 0`, the sender shows a blocking "Receiver has a different Cicada version" error and sends nothing else.

**Message ids**

- A message's `msgId` is assigned by the side that originates it. Each side keeps its own counter, from 1 to 255 and wrapping back to 1 (0 is reserved for HELLO and HELLO_ACK).
- Sender-originated messages: the frames of one program or patch (`STMT` and `END`). The `msgId` stays the same across NACK resend rounds.
- Receiver-originated messages: each `ACTION`, and each `RPC_CALL`. Retries reuse the same `msgId`, and the same call id in `seq`.
- Replies carry the `msgId` of the message they answer, with the replier's own `dir`. Reply types are `ACK`, `NACK`, `HELLO_ACK` and `RPC_RESULT`. A frame's type and `dir` together say whether its `msgId` belongs to the local or the remote counter. For example, an `ACK` with `dir = 0` arriving at the receiver confirms one of the receiver's own messages.
- `ERROR` carries the `msgId` it relates to, or 0.

**Call ids**

- The receiver allocates `seq` call ids 0–255 per session, wrapping. Together with `msgId` they form the sender-side deduplication key `(session, msgId, callId)` (section 13).

**Sender transmit order**

- The frames of one outbound message (`STMT` frames and `END`) are never interleaved with anything else.
- Between messages, the sender's queue is served in this order:
  1. resend round for a NACKed message
  2. `ACK`, `RPC_RESULT` and `HELLO_ACK`-related replies to the receiver
  3. the next new message
- While the model is still streaming a message, its statements keep flowing. Replies wait until that message's `END` and its 6-second ACK/NACK window have passed.

### Types

```ts
export const enum FrameType {
  HELLO = 0x01, HELLO_ACK = 0x02, STMT = 0x03, END = 0x04,
  ACK = 0x05, NACK = 0x06, /* 0x07 PACK reserved */ ACTION = 0x10, RPC_CALL = 0x11, RPC_RESULT = 0x12,
  ERROR = 0x1f,
}

export interface Frame {
  ver: 1;
  dir: 0 | 1;
  type: FrameType;
  session: number;
  msgId: number;
  seq: number;
  frag: number;
  last: boolean;
  codec: 0 | 1 | 2;     // [A2] 0 raw, 1 codec A, 2 codec B
  patch: boolean;       // [A2] header byte 4, bit 7
  payload: Uint8Array;
}

export function encodeFrame(f: Frame): Uint8Array;            // appends CRC; throws if longer than FRAME_MAX
export function decodeFrame(bytes: Uint8Array): Frame | null; // null on bad CRC, version, length or codec 11
```

### Contingency: PACK (reserved, not built) [A1]

Use PACK only if the Dec 12 spike over the air puts a full first screen above 45 s with one statement per frame, and only after the owner approves.

- **Frame:** `type 0x07`, `seq` = seq of the first entry, `frag = 0`, `last = 1`.
- **Payload:** codec output of the body. The body is repeated entries, each `seq[1]`, `len` (varint), then `len` bytes of minified UTF-8 statement.
- **Packing:** when the transport is free, the sender packs the highest-priority ready statements whose compressed body fits `PACK_MAX`. It never waits for more statements. A statement that does not fit alone goes as `STMT` fragments.
- **Receiving and resends:** the receiver stores each entry by `seq`, as if it had arrived in its own STMT. NACK, END and the program hash are unchanged. Resends repack the missing statements.

Measured trade-off (Node, FAST): about 0.94 s fixed cost per transmission. Packing a 9-statement screen into about three 64 B frames cuts it from about 22 s to about 15 s, but one lost frame then costs about three statements.

## 10. Codec

The codec turns one OpenUI Lang statement into as few bytes as possible and back, exactly. Codec A (MVP) is minification plus raw deflate with a preset dictionary that both sides ship. Codec B (stretch) is a token codec.

### Step 1: statement splitter (sender)

A streaming lexer over the model's text that emits a statement each time a line ends at top level.

- Track: inside a double-quoted string (with `\"` and `\\` escapes), and bracket depth for `(`, `[`, `{`.
- At `\n` with depth 0 and not inside a string, emit the buffered line if it is non-empty.
- Skip lines that start with a code fence (three backticks) and blank lines.
- The statement name is the text before the first top-level `=` (trimmed). A name starting with `$` is a state variable.
- On stream end, flush the final buffered line.

### Step 2: validate (sender)

Parse the statements received so far with `createParser(library.toJSONSchema(), library.root)` and attribute errors to the new statement by name (`OpenUIError.statementId`). Errors with `severity: "warning"` are ignored, and so are references listed in `meta.unresolved` that are not yet defined (forward references). Real errors go to the correction loop in section 8.

### Step 3: minify

Remove whitespace outside strings, except a single space where removing it would join two identifier, number or keyword tokens. Test requirement: for every corpus statement, `parse(minify(s))` produces the same result as `parse(s)`.

### Step 4: codec A

```ts
import { deflateRaw, inflateRaw } from "pako";   // [A9] named imports; pako 3 has no default export
import { DICT } from "./dict.generated";         // [A9] Uint8Array, generated by scripts/build-dict.ts

export function encodeA(stmt: string): { bytes: Uint8Array; codec: "raw" | "A" } {
  const raw = new TextEncoder().encode(stmt);
  const z = deflateRaw(raw, { level: 9, dictionary: DICT });
  return z.length < raw.length ? { bytes: z, codec: "A" } : { bytes: raw, codec: "raw" };
}
export function decodeA(bytes: Uint8Array): string {
  return new TextDecoder().decode(inflateRaw(bytes, { dictionary: DICT }));
}
```

The frame header needs to tell raw from compressed: header byte 4 bits 6–5 are the `codec` field, with `00` raw, `01` codec A, `10` codec B.

**Verified Dec 11 [A9]:** pako 3.0.3 honours `dictionary` for raw deflate and raw inflate. With a 140-byte trial dictionary, `fSz=FormControl(...)` went from 117 B raw to 87 B deflated without the dictionary and 62 B with it. Inflating without the dictionary fails, as it should. The day-one task is still a round-trip of the whole corpus.

### The dictionary

`scripts/build-dict.ts` writes `packages/protocol/dict/dict-v1.bin`, `dict-v1.sha256` and `packages/protocol/src/dict.generated.ts`. The generated module exports `DICT` as a `Uint8Array` decoded from an embedded base64 string, so Node tests and both Vite apps load it with no loader configuration [A9].

1. Generate 30 programs with the chosen model on Dec 13: the 10 demo prompts in section 14 plus 20 general ones (forms, tables, confirmations, lists, patches). Save them minified in `corpus/programs/`.
2. **[A8]** Record the JSON payloads of the return path into `corpus/json/` by running the demo flows over loopback: at least 20 ACTION payloads `{t,m,c,f}`, 20 RPC_CALL payloads `{n,a}` and 20 RPC_RESULT payloads `{ok,d}`, as minified JSON.
3. Count the most frequent substrings of 4 to 40 bytes across the program corpus. Examples: component calls like `=FormControl("`, `Input("`, `SelectItem("`, `Action([@Run(`, `@ToAssistant("`, `Query("`, `Mutation("`, `{rows:[]}`, `.status=="success"?`, `"primary"` and `null,null,`. Do the same separately for the JSON corpus, for example `{"t":"c","m":"`, `"n":"register_household"`, `{"ok":true,"d":{` and the tool argument keys.
4. Write a buffer of at most 8 KB. The JSON section (at most 1 KB) goes first; the program section fills the rest, **most frequent last**, because deflate matches nearby bytes more cheaply.
5. Write `dict-v1.sha256`. The first 4 bytes go into `HELLO` as `dictHash`, with `dictId = 1`.

Freeze the dictionary on Dec 16. Any later change bumps `dictId` and rebuilds both apps. Hold out 10 corpus programs from dictionary building and use only those for the benchmark, so the numbers aren't flattered.

### Send order (priority queue)

| Priority | Statement kind | Why |
|---|---|---|
| P0 | `root` | The shell renders first |
| P1 | Statements named directly in `root`, and `$variable` declarations | Layout and state skeleton |
| P2 | Other component statements | Visible controls |
| P3 | `Query` and `Mutation` statements | Defaults render immediately; real data later |
| P4 | Literal arrays and objects (data) | Largest and least urgent |

Within a priority, keep emission order. Classification uses only the statement's own right-hand side, so it works while streaming.

### Codec B (stretch S1)

A token codec over the same lexer:
- `0x00–0x1F`: punctuation, operators and `true` / `false` / `null`
- `0x20–0x7F`: component, built-in function and action names, indexed from the sorted library schema plus the built-in list
- `0x80–0xBF`: per-message identifier references (a new identifier is introduced once, inline)
- `0xC0` plus varint length: UTF-8 strings
- `0xC1` plus varint: integers
- `0xC2` plus length: other numbers as text

The encoder picks the smaller of A and B per frame.

### JSON baseline for the byte HUD

Port `benchmarks/thesys-c1-converter.ts` from the OpenUI repo (MIT) into `packages/bench` to convert a parse result into Thesys C1 JSON. Report four numbers per screen: OpenUI raw, OpenUI codec A, JSON raw, and JSON deflated with a JSON dictionary built the same way from the same corpus. Comparing compressed with compressed keeps the claim fair.

**[A15]** The JSON is measured minified; a patch's JSON is the whole screen after it, since C1 has no patch form; the C1 dictionary is trained on the full-screen programs only, so it cannot memorise a base screen that every patch repeats. `pnpm bench` writes `docs/bench-bytes.md`.

## 11. Audio transport

The audio transport plays frames through the speaker and decodes frames from the microphone with ggwave, one frame per transmission, taking turns so the two devices never talk at once. It implements the same `Transport` interface as the loopback transport.

### Transport interface

```ts
export interface Transport {
  readonly name: string;           // "audio" | "loopback" | "broadcast" | "sms"
  readonly mtu: number;            // FRAME_MAX for this link
  start(): Promise<void>;          // must be called from a user gesture for audio
  send(frame: Uint8Array): Promise<void>;     // resolves when the frame has finished playing
  onFrame(cb: (frame: Uint8Array) => void): () => void;
  onBusyChange(cb: (busy: boolean) => void): () => void;  // channel activity
  stop(): void;
}
```

### Setup

```ts
import factory from "ggwave";
const gg = await factory();
gg.disableLog();
// Restrict decoding to the chosen protocol BEFORE init (fewer false positives).
// [A9] ProtocolId values are enum objects, and the object also has a "values" key: filter by name.
const PROTOCOL_KEYS = Object.keys(gg.ProtocolId).filter((k) => k.startsWith("GGWAVE_PROTOCOL_"));
for (const k of PROTOCOL_KEYS) gg.rxToggleProtocol(gg.ProtocolId[k], 0);
gg.rxToggleProtocol(gg.ProtocolId[`GGWAVE_PROTOCOL_${PROTOCOL}`], 1);

const ctx = new AudioContext({ sampleRate: 48000 });   // read ctx.sampleRate; Android may differ
const params = gg.getDefaultParameters();
params.sampleRateInp = ctx.sampleRate;
params.sampleRateOut = ctx.sampleRate;
params.operatingMode = gg.GGWAVE_OPERATING_MODE_RX_AND_TX; // OR with GGWAVE_OPERATING_MODE_USE_DSS if the spike says so.
// [A11] Both ends must use the same DSS mode: a mismatched decoder returns scrambled bytes, not nothing.
// [A11] At most 4 live instances: a 5th init() aborts the module.
const instance = gg.init(params);
```

Verified in Node on Dec 11: with only AUDIBLE_FAST enabled for receiving, a FAST transmission decodes and a NORMAL one does not.

### Sending

1. `const wave = gg.encode(instance, frameBytes, protocolId, VOLUME).slice()`. Copy at once; the view is overwritten by the next call.
2. `const samples = new Float32Array(wave.buffer, wave.byteOffset, wave.byteLength / 4)`.
3. Copy into an `AudioBuffer` (1 channel, `ctx.sampleRate`) and play it with an `AudioBufferSourceNode`; resolve `send()` on `ended`.
4. Frames play strictly one after another, with a 150 ms gap. The send queue is owned by the transport, and is served in the order given in section 9 [A5].

### Receiving

1. `getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } })`. Browser voice processing destroys the tones; these three flags are mandatory.
2. An `AudioWorkletProcessor` collects 128-sample render blocks into Float32 chunks and posts them to the main thread (or a Web Worker hosting ggwave). **[A11]** The chunk size is `Math.round(params.samplesPerFrame × ctx.sampleRate / 48000)`: 1,024 at 48 kHz, 941 at 44.1 kHz. A fixed 1,024 decodes nothing at 44.1 kHz.
3. For each chunk: `const out = gg.decode(instance, new Int8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))`. If `out.length > 0`, copy it with `.slice()`, view it as `Uint8Array` [A9] and pass it to `decodeFrame`. Drop frames that fail CRC.
4. Compute the RMS of each chunk. Above a threshold for 3 chunks in a row means the channel is busy; below it for 1.5 seconds means idle. Expose this through `onBusyChange`.

### Turn-taking (half-duplex)

| Side | Rule |
|---|---|
| Sender | Transmits a whole message (`STMT` frames then `END`), then listens for up to 6 seconds for `ACK` / `NACK` before sending anything new. Queued replies are sent in the order given in section 9 [A5] |
| Receiver | Never transmits while busy or while a message is incomplete and less than 8 seconds old. Outgoing frames (NACK, ACK, ACTION, RPC_CALL) wait in a queue until the channel has been idle for 1.5 seconds |
| Both | Ignore frames with their own `dir` (own echo). Back off a random 300–900 ms if the channel turns busy just before sending |

Queries in a newly received program would fire RPC calls while the sender is still transmitting. The receiver's RPC layer holds those calls in the queue until the current message is complete, so tool calls never collide with incoming frames.

### Phone specifics

- Start audio from a tap ("Start listening"); browsers block audio until a user gesture.
- Keep the screen on with `navigator.wakeLock.request("screen")` while listening.
- Serve over HTTPS (the microphone requires a secure origin). Install the PWA while online, then switch to airplane mode.
- Test on Android Chrome first. Note iOS Safari as untested in the README.

### Dec 12 audio spike (`scripts/audio-spike.html`)

A single standalone page, no framework, opened on both laptop and phone. It is the first thing built.

1. Controls: mode ("send" or "receive"), a protocol picker (Normal, Fast, Fastest), DSS on or off, frame size (20, 60, 120 bytes) and volume.
2. Send 20 random binary frames per setting, each tagged with an index and a CRC.
3. The receiver counts frames decoded, CRC passes and time per frame, and exports a CSV.
4. Include one frame containing all 256 byte values to prove binary safety. Send it as two 128-byte frames, because 256 bytes exceeds the 140-byte limit.
5. **[A1, A11]** Airtime is set by the waveform, so the page computes it exactly from `encode()` for every setting (the Node table is in `docs/BENCHMARKS.md`). The receiver also shows the observed spacing between frames as a sanity check. Over the air the spike measures success only.
6. Run at 0.5 m, 1 m and 2 m, in a quiet room and with background talk.

Pick the protocol, DSS setting, volume and `FRAME_MAX` with the best **effective bytes per second at 95% or better success**. Write the results into `docs/BENCHMARKS.md` and set `CICADA_PROTOCOL`, `CICADA_DSS`, `CICADA_VOLUME` and `CICADA_FRAME_MAX`. **[A12] `pnpm spike:report` does both from the CSVs.**

## 12. Receiver

The receiver turns frames into statements, statements into a program, and renders that program continuously while it is still arriving. It always recomputes the displayed program from scratch, so frames can arrive in any order without corrupting state.

### Message state

```ts
interface InboundMessage {
  msgId: number;
  mode: "full" | "patch";          // from the patch bit (header byte 4, bit 7) on any frame
  frags: Map<number, Map<number, Uint8Array>>;  // seq -> frag -> bytes
  lastFrag: Map<number, number>;                // seq -> index of fragment marked last
  statements: Map<number, string>;              // seq -> decoded statement text
  count?: number; hash?: Uint8Array;            // from END
  firstFrameAt: number; lastFrameAt: number;
  nackRounds: number; complete: boolean;
}
```

### Processing a frame

1. `decodeFrame`; drop on bad CRC, wrong version, own `dir`, or unknown session. With no session yet, accept only `HELLO` [A5].
2. `HELLO`: compare `libHash` and `dictHash` with local values and reply `HELLO_ACK` with `ok`. On mismatch, show a blocking error: "This phone has a different Cicada version. Reinstall while online." If the session differs from the current one, reset as described in section 9 [A5].
3. `STMT`: store the fragment. When fragments `0..last` are all present, join them, decode by the `codec` bits, store the text under `seq`, then rebuild the display program.
4. `END`: store `count`, `mode` and `hash`. Start the 1.5-second completion timer.
5. `ACK` (`dir = 0`): confirms the receiver's own `ACTION` or `RPC_CALL` with that `msgId` [A5]; stop retrying it.
6. `RPC_RESULT`: hand it to the RPC layer (section 13).

### Building the display program

```ts
const partial = [...msg.statements.entries()].sort(([a], [b]) => a - b).map(([, s]) => s).join("\n");
const display = msg.mode === "patch"
  ? mergeStatements(base, partial)   // always from the committed base, never incrementally
  : partial;
```

- Recomputing from the committed `base` each time is what makes out-of-order arrival safe: a patch's new `root` may arrive before the statements it references, and those simply appear once they land.
- Render with `<Renderer library={library} response={display} isStreaming={!msg.complete} … />`. OpenUI drops unresolved references from arrays while streaming, so partial programs render cleanly.
- When the message completes: verify `programHash` over the joined, minified statements, set `base = display`, and mark complete.

### Completion and NACK

- After `END` plus 1.5 seconds of channel idle: if every `seq < count` is present, queue `ACK`. Otherwise queue `NACK` with the bitmap of missing statements.
- If statements arrive but no `END` within 8 seconds of the last frame, queue `NACK` with an empty bitmap (meaning "resend END").
- After 3 NACK rounds, stop asking, mark the message complete with what arrived, and show "1 card could not be received" in the status bar. The UI stays usable. **[A13]** A round counts once it is answered; an unanswered NACK is repeated, up to 5 times in a row (see `docs/PROTOCOL.md`). **[A16]** No resend repeats the previous copy's bytes: statements switch encoding, control frames carry a copy number in `seq`.

### Persistence

After each completed message and on every `onStateUpdate`, save `buildMessage({ content: base, context: { formState }, attributes: { library: libHash, session }, end: true })` to `localStorage` (wrapped in `try` / `catch`). The `session` attribute is new in v1.1 [A5]. On load, `parseMessage` restores the program and the session byte, and `formState` is passed as the Renderer's `initialState`. A reload in airplane mode keeps the screen and the half-filled form.

### Status the receiver must show

| State | Status bar text |
|---|---|
| Idle, listening | "Listening" with a live mic level dot |
| Receiving | "Receiving 4 of 9" (count unknown until END: "Receiving 4") |
| Waiting after NACK | "Waiting for 1 card" |
| Sending | "Sending 18 bytes" |
| Complete | "Received 143 bytes in 21 s" for 3 seconds, then "Listening" |
| New session | "New session" for 3 seconds after a sender reset [A5] |
| Offline badge | "Offline" when `navigator.onLine` is false (proves airplane mode on camera) |

## 13. Return path

Only three things ever travel from the phone back to the laptop: action events, tool calls, and protocol replies (ACK, NACK, HELLO_ACK). Everything else stays on the phone in `$variables`.

### What costs bytes and what doesn't

| Interaction on the phone | Bytes over air |
|---|---|
| Typing in an input, picking a select option, switching tabs, toggling a ternary | 0 |
| `@Set` / `@Reset` button actions | 0 |
| A `Query` whose arguments don't change | 0 after the first result (cached) |
| A `Query` re-run because a bound `$variable` changed | 1 RPC round trip (debounced) |
| `@Run` of a `Mutation` | 1 RPC round trip |
| `@ToAssistant(...)` | 1 `ACTION` frame (plus fragments), then a patch comes back |
| `@OpenUrl(...)` | 0: shown as "Link saved for later" since the phone is offline |

The HUD counts these on both screens. In the demo, call out the zero-byte interactions explicitly.

### Actions

```ts
function onAction(e: ActionEvent) {
  if (e.type === "continue_conversation") {
    rpc.sendAction({ t: "c", m: e.humanFriendlyMessage, c: e.params?.context ?? null, f: e.formState ?? {} });
  } else if (e.type === "open_url") {
    toast("Link saved for later");
  }
}
```

- `ACTION` payload is codec A compressed JSON with short keys `{ t, m, c, f }`. Omit empty fields. Drop form fields whose value equals the declared default.
- The sender receives it, replies `ACK`, and calls `POST /api/turn` with `action: { message, context, formState }`. The answer streams back as a patch message.
- Where the `@ToAssistant` context lands in `ActionEvent` (`params.context` above) is still to be confirmed in a browser (see Open items).

### Tool calls (toolProvider over the air)

```ts
const toolProvider = Object.fromEntries(
  TOOL_NAMES.map((name) => [name, (args: Record<string, unknown>) => rpc.call(name, args)])
);
// rpc.call: cache by name + JSON(args); allocate msgId (receiver counter) and callId 0-255; encode { n, a } with codec A;
// fragment into RPC_CALL frames; queue until the channel is idle and no inbound message is incomplete;
// resolve with d from RPC_RESULT, or throw with e. Timeout 45 s -> throw (Renderer shows tool-error).
// Re-runs caused by $variable changes are debounced 2 s and coalesced to the latest arguments.
```

On the sender: `RPC_CALL` frames are reassembled and sent to `POST /api/tool` with `callKey = "<session>:<msgId>:<callId>"` [A5]. The result is trimmed before it goes back: at most 5 rows, numbers rounded to 1 decimal, only fields the program reads (keep a per-tool field list). Then it is encoded as `RPC_RESULT` frames with the same `msgId` and `seq` (call id).

### Order in the demo flow

The Register button runs `Action([@Run(reg), @ToAssistant(...)])`. OpenUI runs the steps in order and a failed mutation stops the rest, so the message is sent only after the mutation succeeds. Over the air that is three exchanges: the phone sends `RPC_CALL`; the laptop answers with `RPC_RESULT` and the "Registered" callout appears; the phone then sends `ACTION`, and the laptop starts the model turn. Measure and show the total bytes the phone sent for this step.

### Failure handling

- A failed mutation stops the rest of the action chain (OpenUI behavior), so no `ACTION` is sent. The phone shows the tool error.
- If `RPC_RESULT` never arrives, the receiver retries the call up to 3 times (5 seconds apart), then fails the promise.
- Duplicate `RPC_CALL` frames with the same `(session, msgId, callId)` are answered from a sender-side cache, never executed twice. `register_household` must not create two records.

## 14. Demo scenario: flood relief registration

The demo is a flood-relief volunteer registering a household from a phone with no signal. All data is fictional and labeled "Demo data" in the receiver footer.

### Tools (server-side, in-memory)

Four tools [A3]. Each has an input and an output schema; both become JSON Schema in `TOOL_SPECS` (section 7).

```ts
import { z } from "zod/v4";

const Clinic = z.object({ name: z.string(), km: z.number(), open: z.boolean() });

export const tools = {
  register_household: {
    description: "Register a flood-affected household. Returns an id and ration packs allocated.",
    input: z.object({ name: z.string().min(2), phone: z.string().optional(),
                      size: z.enum(["1", "3", "5"]), need: z.enum(["food", "water", "med", "shelter"]) }),
    output: z.object({ id: z.string(), packs: z.number() }),
    run: (a) => ({ id: nextId("H"), packs: a.size === "5" ? 3 : a.size === "3" ? 2 : 1 }),
  },
  list_clinics: {
    description: "Nearest open clinics or aid points for a need, closest first, max 3.",
    input: z.object({ need: z.enum(["food", "water", "med", "shelter"]).optional() }),
    output: z.object({ rows: z.array(Clinic) }),
    run: (a) => ({ rows: nearest(a.need).slice(0, 3) }),
  },
  relief_stock: {
    description: "Current relief stock at the ward depot.",
    input: z.object({}),
    output: z.object({ rows: z.array(z.object({ item: z.string(), qty: z.number() })) }),
    run: () => ({ rows: STOCK }),
  },
  registrations_summary: {
    description: "Count of registered households by urgent need, for today.",
    input: z.object({}),
    output: z.object({ rows: z.array(z.object({ need: z.string(), count: z.number() })) }),
    run: () => ({ rows: summarize() }),
  },
};
```

Validate every input with its Zod schema on the server; arguments come from model-written programs on a remote device, so treat them as untrusted. `register_household` is idempotent per RPC call key (section 13).

### Seed data

| Name | Need served | km | Open |
|---|---|---|---|
| Riverside Health Post | med | 1.2 | yes |
| St. Anne Clinic | med | 2.8 | yes |
| Market Road Aid Point | food, water | 0.9 | yes |
| Old School Shelter | shelter | 1.6 | yes |
| Ferry Junction Water Tank | water | 2.1 | no |

Stock: rice bags 140, water sachets 2,300, mosquito nets 85, tarpaulins 40, ration packs 210. Start the registration counter at 41 so the demo shows `H-0042`.

### The 10 benchmark prompts

Used to pick the model (section 5), build the corpus and dictionary (section 10), and record replay files (section 8).

1. "I'm a flood relief volunteer in Ward 4. Register a household."
2. "Show relief stock at the depot."
3. "Which aid points are open near me for water?"
4. "Today's registrations by urgent need, as a chart."
5. "Record a water point as working or broken."
6. "Shelter headcount check-in for tonight."
7. "Confirm a ration pack handover to household H-0042."
8. "Report a blocked road with a short note."
9. "Volunteer shift check-in with my name and ward."
10. "Request a boat pickup for a family of five."

Follow-up prompts for patches: "Add a field for children under five." "Show the nearest clinics." "Change the title to Ward 5."

The children-under-five follow-up should produce three statements: a new `$var`, a new `FormControl`, and `frm` rewritten to include it. Its reference shape (merged onto Example 1, it parses with zero errors) is:

```
$ch = "0"
fCh = FormControl("Children under 5", Input("ch", "0", "number", null, $ch))
frm = Form("reg", btns, [fNm, fPh, fSz, fCh, fNd])
```

### Demo script (`docs/DEMO.md`, about 2 minutes 30 seconds)

| Time | Action | What the audience sees |
|---|---|---|
| 0:00 | Show the phone's airplane mode and the receiver's "Offline" badge | No network on the phone |
| 0:10 | Type prompt 1 on the laptop | Model streams on the laptop; chirps start |
| 0:15 | — | Phone shows the header within seconds, then fields appear one by one; HUD bytes climb |
| 0:50 | Volunteer fills the form; changes "People" | HUD on both screens stays at 0 bytes during local interaction |
| 1:10 | Tap Register | Phone chirps a short burst; "Registered, Packs: 3" appears on the phone and "register_household → H-0042" in the laptop's turn log [audit A11: the reference program's Callout shows no id] |
| 1:25 | Phone sends the action; laptop streams a patch | Clinic table appears under the form (2–3 statements) |
| 1:50 | Type "Add a field for children under five"; cover the phone mic while the second statement plays [A10] | Part of the patch lands (the form is still there, without the new field); status shows "Waiting for 1 card"; uncover; NACK chirp; the new field fills in |
| 2:15 | Point at the HUD | Bytes over air vs JSON raw and deflated for the same screens |
| 2:30 | Close line | "No internet. No data plan. Just sound." |

**[A10]** The 1:50 step used "Change the title to Ward 5" in v1.0. That patch is a single statement, so covering the mic loses all of it and nothing partial can render. The children-under-five patch has three statements. If the mic is covered for the middle one (`fCh`), `$ch` and the new `frm` arrive. The form re-renders without the missing field, because OpenUI drops unresolved references while streaming, and the field appears after the NACK resend.

## 15. Screens

Two screens, both dark, high contrast and legible on camera from a meter away. The laptop explains what is happening; the phone just works.

### Sender console (laptop, 1440 × 900 minimum)

```
┌ Cicada · sender ─────────────────────────── transport ▾  protocol ▾  vol ─●─ ┐
│ PROMPT + TURN LOG        │ MIRROR (what the phone gets)   │ HUD                │
│ [ prompt box ] [Send]    │  OpenUI Renderer, same library │  This message 143 B  21.4 s
│                          │                                │  OpenUI raw     402 B
│ > Register a household   │  statement strip:              │  OpenUI codec A 143 B
│   full · 9 stmts · 143B  │  [root✓][hdr✓][frm✓][fNm…]...  │  JSON raw     1,180 B
│ < RPC register  18 B     │   queued · sending · sent ·    │  JSON deflated  402 B
│ < ACTION        24 B     │   acked · resent               │  Effective rate 9.6 B/s
│ > patch · 3 stmts · 61B  │                                │  Phone sent  42 B total
│                          │  [ live level meter / waveform ]│  [ frame log ]
│ [Reset] [Replay mode]    │                                │  [Drop next 2 frames] (loopback)
└──────────────────────────────────────────────────────────────────────────────────┘
```

The numbers in the sketch are placeholders. Every number on screen must be measured, never hardcoded.

- **Statement strip:** one chip per statement with its name and state: queued (grey), sending (pulsing), sent (white), acked (green), resent (amber), dropped by validation (red).
- **Transport selector:** audio, loopback (with loss, reorder and duplicate sliders), broadcast (two tabs on one machine for development).
- **Replay mode** toggles `DEMO_REPLAY` behavior for rehearsals without the model.

### Receiver (phone, portrait)

```
┌─────────────────────────────┐
│ ● Receiving 4 of 9  Offline │   status bar (section 12) + mic level dot
│ 112 B received              │
├─────────────────────────────┤
│                             │
│   OpenUI Renderer           │   full width, generous padding
│   (the generated UI)        │
│                             │
├─────────────────────────────┤
│ ▴ Details                   │   collapsible sheet: statement strip,
│                             │   frame log, versions, bytes sent
│ Demo data                   │
└─────────────────────────────┘
```

- First launch shows one large "Start listening" button (audio needs a tap), then requests the wake lock.
- Status changes fade in; a newly arrived statement pulses its chip in the details sheet.
- Use the OpenUI library's default theme for the generated UI; style only the shell.

### Visual identity

Name and wordmark "Cicada". Dark background (#0E1110), off-white text, one accent green (#7BD389) for live and success states, amber (#F2B84B) for waiting and resends. Monospace for bytes and logs. No mascot or illustration needed.

## 16. Testing and acceptance criteria

The protocol is tested in Node without audio first, so every bug found over the air is an audio bug, not a protocol bug. `pnpm test` must pass before any commit that touches `packages/protocol`.

### Unit tests (vitest)

| Area | Must cover |
|---|---|
| CRC-8 | Known vectors (CRC-8/SMBUS: `"123456789"` → `0xF4`); a single flipped bit is always detected |
| Frames | Encode and decode round-trip for every frame type and every flag combination, including `codec` 0–2 and `patch` [A2]; rejects bad CRC, wrong version, short frames, `codec` 11 and frames over `FRAME_MAX` [A9] |
| Fragmentation | Payload of exactly `FRAME_MAX − 6`, one byte more, 16 fragments, and 17 fragments (error `0x04`) |
| Splitter | Strings containing `=`, brackets and escaped quotes; statements spanning lines inside brackets; code fences; blank lines; final flush |
| Minify | For every corpus statement, `parse(minify(s))` equals `parse(s)` |
| Codec A | Round-trip of every corpus statement and every `corpus/json` payload [A8]; raw fallback when compression doesn't help; dictionary hash is stable across builds |
| Program hash | Sender and receiver compute the same hash for the same statements in any arrival order |
| Merge | `mergeStatements` applied from base produces the same result whatever order patch statements arrive in |
| Sessions [A5] | Late-start receiver syncs on the next HELLO; a new session resets the receiver; `msgId` wrap skips 0; replies matched by type and `dir`; duplicate RPC_CALL executes once |

### Property tests (fast-check, over the loopback transport)

For each corpus program, at loss rates of 0%, 10%, 30% and 50%, with random reordering and 10% duplication:

- After at most 3 NACK rounds, the receiver's final source equals the sender's (by program hash).
- At 50% loss, record how many programs need the full 3 rounds. Report it in `docs/BENCHMARKS.md`.
- No exceptions are thrown and no statement is rendered twice.

### Integration tests

1. Server in replay mode → sender → loopback → receiver in Playwright (Chromium). The rendered DOM contains the expected labels for prompt 1.
2. The patch flow: the follow-up adds the clinic table without losing typed form values.
3. The RPC flow: Register produces exactly one `register_household` record, and the callout appears.
4. Audio without air: in Node, `encode` each frame type with ggwave and feed the waveform straight into `decode`. This proves bindings, sizes and binary safety without speakers. (A version of this ran successfully on Dec 11; see section 21.)

### Physical test matrix (manual, logged in `docs/BENCHMARKS.md`)

| Distance | Room | Volume | Record |
|---|---|---|---|
| 0.5 m | quiet | 25 | success %, effective B/s, full-screen time |
| 1 m | quiet | 25 | same |
| 2 m | quiet | 35 | same |
| 1 m | background talk | 35 | same |
| 1 m | phone screen locked | 25 | confirm wake lock keeps the mic alive |

### Acceptance by milestone

| ID | Accepted when |
|---|---|
| M1 | Spike CSV shows 95% or better at 1 m for the chosen settings; the all-bytes frames round-trip |
| M2 | Each of the 10 prompts returns a program that parses with zero non-warning errors at least 9 times out of 10 |
| M3 | Invalid statements never reach the queue; correction loop fixes or drops them |
| M4 | `docs/PROTOCOL.md` matches the code; all frame tests pass |
| M5 | Codec A is smaller than minified raw on the held-out set on average |
| M6 | UI visibly builds during transmission; arrival order doesn't change the final render |
| M7 | 30% simulated loss recovers fully in 95% of property-test runs |
| M8 | Submit and tool call round-trip over air at 1 m |
| M9 | A follow-up patch of 2–3 statements merges without losing form state |
| M10 | HUD numbers match the bench script for the same screens |
| M11 | Receiver installs, then works in airplane mode after a cold start |
| M12 | Loopback loss, reorder and duplication sliders work in the sender console |
| Demo | Five consecutive full runs of `docs/DEMO.md` with no restart and no crash |

## 17. Build plan

Nine days, four gates. The audio spike runs first, on Dec 12, before anything else is built, and Dec 15 is the hard cutoff for sound working end to end.

| Date | Build | Gate at end of day |
|---|---|---|
| Dec 12 | **Step 0: audio spike** (`scripts/audio-spike.html`), 2–3 hours. Then accounts, Nebius key and credits, Discord eligibility question, monorepo scaffold, model benchmark on the 10 prompts | **Gate A:** 95%+ frame success at 1 m with some protocol, and at least 8 B/s effective. If not, try DSS, smaller frames, ultrasound on Dec 13 morning |
| Dec 13 | `packages/protocol`: frames, CRC, fragmentation, splitter, minify. Generate the 30-program corpus. Dictionary v0, codec A, all unit tests | Gate A re-check if it failed: still failing by end of Dec 13 → stop and switch to the backup project (Tell) |
| Dec 14 | Agent server (`/api/turn` SSE, prompt, tools, replay mode). Sender splitter, validator, queue. Loopback and BroadcastChannel transports. Receiver reassembly and render | **Gate B:** a full program renders progressively across two browser tabs with 30% simulated loss and recovers via NACK |
| Dec 15 | `packages/transport-audio` in both apps: playback queue, AudioWorklet capture, decode, busy detection, turn-taking. First over-air screen | **Gate C (hard):** full first screen over air at 1 m with 90%+ first-pass frames. Fail → switch to Tell |
| Dec 16 | NACK and retransmit over air, `HELLO` handshake and sessions [A5], program hash, byte HUD with JSON baseline. Record `corpus/json` [A8]. **Freeze dictionary v1** | NACK recovery works over air after covering the mic |
| Dec 17 | Return path: `ACTION`, RPC `toolProvider`, sender tool execution. Edit-mode patches. PWA offline install. Persistence | **Gate D:** `docs/DEMO.md` runs end to end once |
| Dec 18 | Screen polish, record replay files, held-out benchmark, physical test matrix. Stretch S1 (codec B) only if Gate D passed by noon | Three clean rehearsals in a row |
| Dec 19 | Record the 1-minute and 2-minute videos. Write README, `PROTOCOL.md`, `BENCHMARKS.md`. Publish the X post. Submit on Burn The Chat | Submission accepted; post live |
| Dec 20 | Buffer only: answer review questions, fix submission issues. No new features | — |

### If a gate fails

- **Gate A or C fails:** switch to Tell, the backup idea. The streaming parser, library and server work carries over; audio work is dropped. **[A6] Tell is not described in this spec. The owner must supply a one-paragraph brief (what it is and its demo) before Dec 13, so the switch can be made without a planning day.**
- **Gate B fails:** the protocol has a bug. Fix it in Node tests before touching audio again.
- **Gate D fails on Dec 17:** cut the edit-mode patch from the demo and show only form, submit, and NACK recovery. Do not cut NACK recovery; it is the core of the story. (Without patches, the NACK moment moves to the first-screen transmission: cover the mic while a field statement plays.)

## 18. Deliverables

The submission is a public repo, two videos, a live X post and the Burn The Chat entry. The README is what judges read; it must make the idea clear in the first screen.

### README.md outline

1. One-line pitch and the 1-minute video (GIF preview plus link).
2. Why: phones without affordable data, links that carry only a few hundred bytes.
3. How it works: the architecture diagram from section 4, in five sentences.
4. Why OpenUI Lang: statements are independent lines, forward references are legal, invalid or missing statements are dropped instead of crashing, and state lives on the client. That lets a UI arrive out of order over a lossy link with only light framing on top. State the honest version: other formats could do this with a custom protocol; OpenUI Lang gets it from its own parsing rules.
5. Byte table: OpenUI raw, codec A, JSON raw, JSON deflated, on the held-out set.
6. Run it: requirements, `.env`, `pnpm install`, `pnpm dev`, phone setup (HTTPS, install PWA, airplane mode).
7. Protocol summary with a link to `docs/PROTOCOL.md`.
8. Limits and roadmap: speed (bytes per second), iOS untested, no encryption yet, SMS and LoRa transports next.
9. Spec deviations: every place the build follows installed types over this spec (rule 2 in section 20).
10. Credits: OpenUI (Thesys), ggwave (MIT), Nebius Token Factory. License: MIT.

### Other docs

| File | Contents |
|---|---|
| `docs/SPEC.md` | This file |
| `docs/PROTOCOL.md` | Frame layout, types, codec bits, sessions and message ids, NACK rules, timing, error codes, with byte-level examples of one `STMT` and one `NACK` frame |
| `docs/BENCHMARKS.md` | Spike results, physical test matrix, property-test results, byte comparison table, model comparison (parse errors and tokens for each candidate) |
| `docs/DEMO.md` | The demo script from section 14, setup checklist, and recovery steps if something fails live |

### Video shot list

**1-minute cut (for the post and submission):**

1. 0–5 s: phone close-up, airplane mode on, "Offline" badge. Caption: "This phone has no internet."
2. 5–25 s: laptop chirps; the form builds on the phone line by line. Byte counter visible.
3. 25–35 s: fill the form; caption "0 bytes: runs on the phone."
4. 35–45 s: type the children-under-five follow-up [A10]; a hand covers the mic; the form re-renders without the new field; uncover; the missing field fills in. Caption: "Lost packets, healed by name."
5. 45–60 s: Register; chirp back; clinic table appears. End card: "Cicada · AI interfaces over sound · built on OpenUI."

**2-minute walkthrough:** the full `docs/DEMO.md` run with the laptop HUD in frame, recorded in one take. Sound on in both.

### X post draft

> Built Cicada for @openuidev Burn The Chat.
>
> The phone in this video has no internet. The AI's interface reaches it through sound, line by line, and keeps working when packets get lost.
>
> Works because OpenUI Lang renders whatever arrives, in any order.
>
> Sound on 🔊 [video] [repo link]

Rewrite it in your own voice before posting; keep the tag, the video and the repo link.

### Submission fields

| Field | Value |
|---|---|
| Name | Cicada |
| One-liner | AI interfaces that travel over sound to phones with no internet, built on OpenUI Lang |
| Track | Wildcard |
| Repo | GitHub URL |
| Demo video | The 1-minute cut |
| Try-it link (optional) | Deployed sender and receiver URLs |

## 19. Risks and fallbacks

The biggest risk is audio reliability and speed; every other risk has a cheap fallback. Each row names the signal to watch and what to do.

| Risk | Signal | Fallback |
|---|---|---|
| Audio too unreliable | Spike under 95% at 1 m on every setting | Try DSS, smaller `FRAME_MAX`, ultrasound, phone closer. Still failing by end of Dec 13: switch to Tell |
| Audio too slow for a watchable demo | Full first screen over 45 s | Tighten prompt rules (fewer statements, shorter labels), send priority order, trim data rows. Then, with owner approval, the PACK contingency (section 9) [A1]. Cut the video around transmission, but show one uninterrupted take in the 2-minute version |
| Phone browser voice processing | Decodes fail on phone, work on laptop | Confirm the three `getUserMedia` flags; try another Android browser; use the devices' built-in speakers and mics, never Bluetooth audio |
| ggwave enum or binding differences | Protocol IDs or binary data behave oddly | Resolved for ggwave 0.4.0 on Dec 11 (section 21). Re-run the Node encode-decode test after any version change |
| pako dictionary not applied to raw deflate | Round-trip fails or no size gain | Resolved for pako 3.0.3 on Dec 11 (section 10). If a future version regresses, pin 3.0.3; `fflate` is no longer planned [A7] |
| Model writes invalid OpenUI Lang | Parser errors above 1 in 10 | Correction loop; few-shot examples; switch model; Gateway fallback for first screens |
| Model ignores brevity rules | Programs over 12 statements | Lower `max_tokens`; add a second example; reject and regenerate once |
| Venue or home internet fails during recording | Model calls time out | Replay mode with recorded outputs (section 8) |
| Collisions in half-duplex | Frames lost when both talk | Busy detection and backoff (section 11); receiver never sends during an incomplete message |
| Prize eligibility for Nigeria | Discord answer | Decide early; it doesn't change the build, but it changes how much polish time is worth it |
| Judges see it as a gimmick | Feedback in Discord or comments | Lead with the problem (no data, constrained links), show the byte table, mention SMS and LoRa as the same protocol on other links |
| Scope creep | Stretch work before Gate D | Rule: no stretch work until every MVP acceptance test passes |

## 20. Rules for the coding agent

These rules override the agent's defaults. Paste this section at the top of the agent's instructions.

1. **Build in the order of section 17.** Step 0 is the standalone audio spike. Do not scaffold apps or write UI before the spike results are in `docs/BENCHMARKS.md`.
2. **Verify every external API against installed types.** Before calling OpenUI, ggwave, pako or Nebius, open the package's `.d.ts` or bindings source in `node_modules`. If this spec is wrong, follow the types and add a note under "Spec deviations" in the README.
3. **Never invent components, props, tools or protocol fields.** Components come only from `cicadaLibrary`; tools only from section 14; frame fields only from section 9.
4. **No placeholders.** No `TODO` stubs, mock numbers or hardcoded HUD values in committed code. Every number on screen is measured.
5. **Protocol first, in Node.** `packages/protocol` and its tests are finished before audio integration. A protocol change updates `docs/PROTOCOL.md` in the same commit.
6. **Tests gate commits.** `pnpm test` passes before every commit that touches the protocol, codec or receiver logic.
7. **Stay in scope.** Nothing from "Out of scope" (section 3). No stretch work until every MVP acceptance test passes and the human approves.
8. **Secrets stay server-side.** `NEBIUS_API_KEY` and `THESYS_API_KEY` exist only in `apps/server`. Never log them. `.env` is git-ignored.
9. **Copy ggwave results immediately** with `.slice()`; its typed arrays are views into WebAssembly memory that the next call overwrites. Read decoded bytes as `Uint8Array` [A9].
10. **Browser audio rules:** start the `AudioContext` from a user tap, disable echo cancellation, noise suppression and auto gain, serve over HTTPS.
11. **Never send `]]>openui:` markers to the model.** Strip them with `parseMessage` before building history.
12. **Log every frame** with direction, type, ids, size and time, in both apps.
13. **Report at each gate.** At the end of each day in section 17, write a short status: what passed, what failed, measured numbers, and the decision needed. Stop and ask at Gate A and Gate C failures instead of pushing on.
14. **Small commits** with the milestone ID in the message. Keep the repo runnable after every commit.
15. **Ask before** adding a dependency not listed in section 5, changing a frame layout, implementing the reserved PACK frame, or changing the demo script.

## 21. Sources and verification

Pages opened while writing the v1.0 spec on Dec 11, 2026. Re-check the hackathon page and rules panel on Dec 12.

**Hackathon**
- [Burn The Chat](https://burnthechat.com) and [leaderboard](https://burnthechat.com/leaderboard)
- [OpenUI Discord](https://discord.com/invite/Pbv5PsqUSv)

**OpenUI**
- Docs: home, Getting started, Surfaces, Integrations
- OpenUI Lang: overview, Syntax, Specification 1.0, What's new in 1.0
- The Renderer, Defining components, System prompts
- Actions, Reactive state, Incremental editing, Message protocol
- Tools: agent-side vs UI-side, Channels, A2UI
- react-lang API, CLI, Benchmarks
- GitHub: thesysdev/openui (MIT)

**ggwave**
- GitHub: ggerganov/ggwave (MIT), JavaScript README, Emscripten bindings, C/C++ header

**Nebius**
- Token Factory API base URL `https://api.tokenfactory.nebius.com/v1`, confirmed by third-party references (VoltAgent, Browzer docs). Confirm in the Token Factory dashboard on Dec 12.

### Verified on Dec 11 against published packages [A9]

These checks ran in Node, in a scratch folder, against the npm packages. ggwave encoded and then decoded its own output, so no audio went through the air.

| Item | Result |
|---|---|
| Package versions | `@openuidev/react-lang` 1.3.0, `@openuidev/lang-core` 1.3.0, `@openuidev/react-ui` 0.20.3, `@openuidev/cli` 0.6.4, `ggwave` 0.4.0, `pako` 3.0.3 |
| `openuiLibrary` | Exported from `@openuidev/react-ui/genui-lib`; root is `Stack`; all 18 KEEP components exist; `extend` requires keeping `Series` and rejects `ActionExpression` in `remove` |
| Example programs | Example 1 (with `"text"` phone input), Example 2, the Ward 5 patch and the children-under-five patch all parse with zero errors after merging; `mergeStatements` is order-independent for Example 2 |
| `generateSystemPrompt` | Takes `{ library, promptOptions }`; `tools`, `editMode`, `toolExamples` live in `promptOptions`; `ToolSpec` requires `inputSchema` and `outputSchema` |
| `Renderer.toolProvider` | Accepts a function map `{ name: async (args) => result }` or an MCP client |
| `openui generate` | `openui generate <entry> --out <file>` writes the prompt and a `.spec.json` alongside; auto-detects the library and `promptOptions` exports |
| ggwave API | Default export factory; `ProtocolId` enum objects plus a `values` key; `rxToggleProtocol` filtering works; `decode` returns `Int8Array`; all 256 byte values round-trip (as two 128-byte frames); a 141-byte payload encodes without error, so the limit must be enforced by Cicada |
| ggwave airtime (48 kHz, no air) | AUDIBLE_FAST: 1 B 0.94 s, 10 B 1.45 s, 20 B 2.09 s, 40 B 3.24 s, 60 B 4.39 s, 100 B 6.83 s, 120 B 7.98 s, 140 B 9.26 s. AUDIBLE_NORMAL: 1 B 1.07 s, 20 B 2.79 s, 60 B 6.25 s, 120 B 11.63 s, 140 B 13.55 s. AUDIBLE_FASTEST: 1 B 0.81 s, 20 B 1.39 s, 60 B 2.54 s, 120 B 4.33 s, 140 B 4.97 s |
| pako | Named exports only; raw deflate/inflate honour `dictionary` |

### Open items (owner)

- **Tell** (the backup project): one-paragraph brief needed before Dec 13 [A6].
- Prize eligibility for Nigeria, and the full rules panel text: ask on Discord, Dec 12.
- Exact Nebius model IDs: chosen from `GET /v1/models` on Dec 12.
- Over-the-air throughput and per-transmission cost: Dec 12 spike. The airtime above has no microphone, speaker or room in the loop.
- Where `@ToAssistant`'s context argument appears in `ActionEvent` (`params.context` is assumed): confirm with one click in a browser when the receiver first renders Example 1.
