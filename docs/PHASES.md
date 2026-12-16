# Cicada build phases

This file splits [SPEC.md](SPEC.md) into eight phases, 0 to 7, plus Phase 8, added on Dec 14 at the owner's request. They follow the build plan in SPEC §17 and the rules in §20. Each phase ends at a gate: the next phase starts only after the gate passes, or after the owner decides what to do about a failure. Gates A and C are hard stops: if either fails, stop and ask (§20 rule 13).

**Owner tasks.** Every task that needs the owner sits inside its phase, under "Owner". The agent does not ask for these in chat. Hands-on tasks (accounts, devices, recordings) are done by the owner when the phase reaches them. Every decision has a **default**: the agent builds the default unless the owner writes otherwise, so no phase waits on an answer.

**Secrets.** API keys are never pasted in chat or committed. When a script first needs a key, the agent opens the environment's secure credential form for that host, and the key stays server-side (SPEC §20).

| Phase | Name | Calendar | Milestones | Gate |
|---|---|---|---|---|
| 0 | Audio spike | Dec 12 | M1 (measurement) | **A** |
| 1 | Workspace, library and model choice | Dec 12–13 | M2 (prompt side) | Library and prompt generate; model picked |
| 2 | Protocol package | Dec 13 | M3 (splitter, minify), M4, M5 | All protocol unit tests pass |
| 3 | Server, sender and receiver over loopback | Dec 14 | M2, M3, M6, M7, M12 | **B** |
| 4 | Audio transport | Dec 15 | M1 (in the apps) | **C (hard)** |
| 5 | Recovery, sessions and byte HUD | Dec 16 | M7 (over air), M10 | NACK recovery over air; dictionary v1 frozen |
| 6 | Return path, patches and offline PWA | Dec 17 | M8, M9, M11 | **D** |
| 7 | Hardening and submission | Dec 18–19 (Dec 20 buffer) | Demo acceptance | Three clean rehearsals; submission live |
| 8 | Many phones, Wi-Fi and Bluetooth | Dec 14 | A18 | Every phone gets the screen; each tap answered on its own phone; all earlier gates still pass |

---


**Devices (Dec 12).** The owner has no laptop-and-phone pair. Default plan:
- **Gates A and C, and the mic-cover test.** The agent runs each one through the simulated acoustic channel (`pnpm spike:sim`, `docs/BENCHMARKS.md` §3b). That run uses the same frames and the same decoder as production, and the gate is recorded as **simulated**. A real run replaces the simulated result whenever devices become available.
- **What still needs real hardware:** Phase 6's offline run on the phone, Phase 7's physical matrix, the rehearsals and the demo videos. The entry is a phone receiving over sound, so a video of a simulation would show something the project hasn't proven. The minimum kit is one laptop (any OS, Chrome) and one Android phone with Chrome; borrowed devices are fine. They're needed by Dec 18, the start of Phase 7.

## Phase 0: Audio spike

**Goal.** Prove that ggwave can move binary frames between a laptop and an Android phone through the air. Pick the protocol, DSS setting, volume and `FRAME_MAX` with the best effective bytes per second at 95% or better success. Nothing else is built until the results are in `docs/BENCHMARKS.md` (§20 rule 1).

**Spec:** §11 "Dec 12 audio spike", §1 success bar, §16 integration test 4, §21.

**Deliverables**
- `scripts/audio-spike.html`, a standalone page with no framework, served over HTTPS on the LAN by `pnpm spike`. The same page runs on both devices and has:
  - a send mode that sweeps protocols (Normal, Fast, Fastest), DSS on or off, frame sizes (20, 60 and 120 bytes) and volume, sending 20 tagged, CRC-checked binary frames per setting
  - a binary-safety pair covering all 256 byte values
  - a receive mode using the §11 capture path (`getUserMedia` with the three processing flags off, AudioWorklet chunks of `samplesPerFrame × rate / 48 kHz` samples, A11) that counts decodes, CRC passes and exact payload matches per setting, and exports a CSV
  - a self-test that encodes and decodes inside the page with no audio, to prove the WebAssembly bindings work on that device
  - the ultrasound fallback for the Dec 13 retry: three opt-in ultrasound protocols on send, and a band selector on receive (A12)
- `pnpm spike:report`: reads the CSVs in `docs/bench/`, applies the Gate A rule, writes the verdict into `docs/BENCHMARKS.md` and prints the `.env` settings.
- Unit tests for the spike's frame format, CRC-8 and statistics.
- A Node encode→decode test through ggwave (an early version of integration test 4).
- A browser end-to-end test: Chromium's fake microphone plays a recorded sweep, and the receive page must decode all of it.
- `docs/BENCHMARKS.md`: the Node airtime table, the run procedure, and the tables the over-the-air results go into.

**Exit, Gate A.** 95% or better frame success at 1 m with some protocol, and at least 8 B/s effective. `CICADA_PROTOCOL`, `CICADA_DSS`, `CICADA_VOLUME` and `CICADA_FRAME_MAX` are set from the results by `pnpm spike:report`. If it fails, retry on Dec 13 morning with DSS, smaller frames or ultrasound. Still failing by the end of Dec 13: stop and switch to Tell.

**Status (Dec 12): Gate A passed, simulated.** With no devices available, the procedure ran through the simulated channel (`pnpm spike:sim`, `docs/BENCHMARKS.md` §3b): eight conditions, all six protocols, both DSS modes, and 20 frames per setting.
- Chosen: `CICADA_PROTOCOL=AUDIBLE_FAST`, `CICADA_DSS=on`, `CICADA_VOLUME=25`, `CICADA_FRAME_MAX=120`. That's 100% at 1 m and 14.8 B/s effective, with 12 dB of level margin.
- Fallback for reverberant rooms: `AUDIBLE_NORMAL`, DSS off, 60 B. It held at least 95% in every condition, at 9.4 B/s.
- The main risk is echo: the chosen setting fails in a 0.8 s room.
- A real over-the-air run (§3) replaces this verdict when devices exist. Everything that runs without air passes.

**Owner**
- None while there are no devices: the agent decides Gate A on the simulated channel (see Devices above).
- When a laptop and an Android phone are available: run the over-the-air sweep in `docs/BENCHMARKS.md` §3. Label the distance `1m`, `0.5m` or `2m` and the room `quiet` or `talk`, because the report reads those labels. Commit the CSVs to `docs/bench/`. Their verdict replaces the simulated one.
- Decision, hosting for the spike page. Default: the laptop serves it with `pnpm spike`. Alternative: the agent deploys `dist/audio-spike/` to a public Netlify URL.

**Parallel work.** Phase 1 doesn't touch audio, so it ran alongside. Phase 2 takes `FRAME_MAX` = 120 from the simulated Gate A.

## Phase 1: Workspace, library and model choice

**Goal.** Set up the pnpm monorepo skeleton, the single component library, the generated system prompt, and a measured model choice.

**Spec:** §5, §6, §7, §14 (prompts and tools), §16 M2.

**Deliverables**
- pnpm workspace (`pnpm-workspace.yaml`, shared strict `tsconfig.base.json`, one vitest run across all packages). Each app and package is created in the phase that fills it, so no empty placeholder packages exist (§20). Phase 1 creates `packages/library` and `apps/server`.
- `packages/library`: `cicadaLibrary`, the trimmed `openuiLibrary` (A4), and `promptOptions` with the two examples as `toolExamples`. Also the library hash (version plus SHA-256 of the JSON Schema).
- `pnpm gen`: `openui generate` writes `generated/system-prompt.txt` and `.spec.json`.
- The four tool contracts (A3) live in `packages/library/src/tools.ts`: Zod input and output schemas, descriptions, annotations and `TOOL_SPECS`. They import only Zod, so the server reads them without loading React. Tool implementations and seed data live in `apps/server/src/tools.ts` and `store.ts`, with Zod validation of untrusted input and the counter that starts at 41 so the demo shows `H-0042`.
- `scripts/bench-models.ts`: lists `GET /v1/models`, then runs the 10 prompts against three Nebius candidates and records non-warning parse errors and output tokens.
  - A screening pass runs 3 tries per prompt per model.
  - An acceptance pass runs 10 tries per prompt on the winner (M2).
  - The scoring logic is unit-tested without the network.

**Status (Dec 12).** Built and tested:
- the workspace, `@cicada/library`, `pnpm gen` and the server's tools
- the model call, prompt building, output cleaning and validation shared with the benchmark
- `pnpm bench:models`

The model run waits on Nebius credits. The API key is saved (Dec 12), and `GET /v1/models` lists 24 models, but every chat call answers `402 Payment Required: You have exhausted your budget`. The screening command is ready to run the moment credits land:

```
pnpm bench:models --models deepseek-ai/DeepSeek-V4.1-Flash-1017,Qwen/Qwen3-30B-A3B-Instruct-2507,zai-org/GLM-5.4 --runs 3
```

In the cloud container the agent works in, Node's built-in fetch only uses the network proxy with `NODE_USE_ENV_PROXY=1` (and `NEBIUS_API_KEY=proxy-injected`, because the proxy adds the real key). On a laptop with `.env`, neither is needed.

**Exit.** The library parses Examples 1 and 2 and the children-under-five patch with zero errors in a test, and the committed prompt matches a fresh generation. The model is chosen and recorded in `docs/BENCHMARKS.md` (M2's acceptance: at least 9/10 clean parses per prompt).

**Owner**
- Claim the hackathon credits on the Nebius Token Factory account (link on the Burn The Chat page). The API key is already saved; the account has no budget yet, so the model choice (M2) and the model corpus (Phase 2) wait on this.
- Decision, the model. Default: the screening winner by fewest parser errors, then fewest output tokens (SPEC §5), confirmed by the 10-run M2 pass.
- Register on Burn The Chat and save the build.
- Ask the eligibility and rules-panel questions on the OpenUI Discord, and record the answers in `docs/NOTES.md` or tell the agent.
- Write the Tell brief, one paragraph covering what it is and its demo, before the end of Dec 13. Gate A falls back to it.

## Phase 2: Protocol package

**Goal.** Build every byte that goes over the air, in pure TypeScript, tested in Node, with no browser or React dependency.

**Spec:** §9, §10, §16 (unit tests), A2, A5, A8, A9.

**Deliverables**
- `packages/protocol`:
  - `crc8`, `varint`, `frames` (`encodeFrame` / `decodeFrame`, enforcing `FRAME_MAX`), fragmentation (16-fragment limit, error `0x04`)
  - the streaming statement splitter, `minify`, the priority classifier (P0–P4) and program hash
  - codec A (pako raw deflate with a dictionary) and the session and message-id rules (A5)
- `corpus/`: 30 programs generated with the chosen model (20 for the dictionary, 10 held out) and the JSON payload samples (A8).
- `scripts/build-dict.ts` → `dict-v1.bin`, `dict-v1.sha256`, `src/dict.generated.ts`.
- `docs/PROTOCOL.md` written alongside the code, with byte-level examples of one STMT and one NACK frame.

**Exit.** Every §16 unit-test area passes. Codec A is smaller than minified raw on the held-out set on average (M5).

**Owner**
- Decision, session and message-id rules (A5). Default: built exactly as SPEC A5 states.
- Decision, `FRAME_MAX`. Default: taken from the Gate A results. If Gate A is still pending, 60 B (BENCHMARKS §2) is used until the results arrive.

**Status (Dec 12).** `packages/protocol` is built and tested (79 tests), with every §16 unit-test area covered. `docs/PROTOCOL.md` describes it, including where the code is stricter than the spec text, and its byte examples are checked by a test. `FRAME_MAX` is 120, from the simulated Gate A.

The corpus pipeline is built and tested: `pnpm corpus:gen`, `pnpm corpus:json` and `pnpm dict:build`, with a fake model in the tests. Without Nebius credits, `corpus/` holds a labelled stand-in, the spec's three hand-written reference programs, so codec A and its tests work today (57% of minified size on those statements). M5, the held-out check, waits on the model corpus. The steps once credits land:

```
pnpm corpus:gen --model <chosen id> && pnpm corpus:json && pnpm dict:build
```

Then commit. Do this before the Dec 16 dictionary freeze.

## Phase 3: Server, sender and receiver over loopback

**Goal.** Run the whole forward path end to end without audio, with simulated loss.

**Spec:** §4, §8, §10 (send order), §12, §15 (layout first, polish later), §16 property tests.

**Deliverables**
- `apps/server`: Hono, `/api/turn` (SSE, full and patch modes, cleaning, merge), `/api/fix`, `/api/tool`, `/api/health`, `/api/reset`, timeouts and retries, `DEMO_REPLAY`.
- `packages/transport`: the `Transport` interface, a `LoopbackTransport` with loss, reorder and duplication, and a `BroadcastChannelTransport`.
- `apps/sender`:
  - splitter, validator and correction loop
  - priority queue, retransmit store, NACK handling
  - mirror Renderer, statement strip and loopback sliders
- `apps/receiver`: reassembly, progressive render from the committed base, completion timers, ACK/NACK, status bar.
- fast-check property tests over loopback at 0, 10, 30 and 50% loss.

**Exit, Gate B.** A full program renders progressively across two browser tabs with 30% simulated loss and recovers through NACK. Property tests show full recovery in 95% or more of 30%-loss runs (M7).

**Owner**
- None new. The server uses the Nebius key from Phase 1. Without it, `DEMO_REPLAY` keeps the apps runnable.
- Decision, the recovery policy (A13): a NACK round counts only once it is answered, unanswered NACKs repeat up to 5 times, and later rounds resend more copies. Frame layouts are unchanged. Default: keep it. The alternative, the spec's literal reading, recovered in 23% of 30%-loss runs.

**Status (Dec 12): Gate B passed.** Built and tested:
- `apps/server`: every route in the deliverables, with replay mode (`pnpm server:replay`) serving the spec's three reference programs from `corpus/replay/`.
- `packages/transport`: loopback and broadcast, with loss, reorder and duplication applied to what each side hears, and airtime computed from the waveform.
- `packages/link` (not in the original layout): `SenderLink` and `ReceiverLink`, the retransmit store, NACK handling, timers and the return path. The apps, the property tests and `pnpm bench:link` share this one implementation instead of copies in each app.
- `apps/sender`, the console: the splitter, validator and one-shot correction loop; statement strip; mirror; HUD with measured values only; frame log; loss sliders; "Drop next 2 frames".
- `apps/receiver`, the phone: progressive render from the committed base, the §12 status bar, the details sheet, and the return path.
- M7: 99.5% full recovery at 30% loss over 200 seeded runs (bar: 95%), never a statement applied twice. `docs/BENCHMARKS.md` §7.
- Gate B: two Chromium tabs over broadcast at 30% loss both ways. The phone renders progressively, asks for the missing cards, and ends with exactly the console's mirror. A second test taps Register on the phone and gets the clinics patch back. Both run in `pnpm test:e2e`; `docs/BENCHMARKS.md` §8.

Brought forward from later phases, because the link needed them to be tested: NACK and selective retransmit, HELLO and HELLO_ACK with the library and dictionary hashes, session adoption, the program-hash check (Phase 5), and the ACTION and RPC return path with the tool provider (Phase 6). Those phases keep their over-the-air exits.

Found along the way:
- **The first screen takes 57 s, not 22 s (A14).** The spec's reference first screen is 14 statements and 516 B in codec A, not 9 and 143 B. The decision is under Phase 5.
- **Broadcast needs one origin.** BroadcastChannel only joins same-origin tabs, so the console's dev server proxies the phone at `/phone/`.
- **Tap payloads.** A real Register tap showed OpenUI's event layout: the context sits at `params.context` and form values are keyed by `$variable`. The phone drops fields still at their declared default (§16), which shrinks the payload; the laptop restores them from the program.
- **OpenUI's Inspect widget** mounts on every development page; it is off unless the URL has `?devtools=1`.

## Phase 4: Audio transport

**Goal.** Swap loopback for sound in both apps.

**Spec:** §11.

**Deliverables**
- `packages/transport-audio`:
  - the ggwave wrapper, built from the Phase 0 code
  - an AudioWorklet capture in rate-scaled chunks (A11), one decoder in the fixed DSS mode, and a playback queue with a 150 ms gap
  - RMS busy detection and half-duplex turn-taking with backoff
  - wake lock and "Start listening"
- Integration test 4 promoted into this package.

**Exit, Gate C (hard).** A full first screen over the air at 1 m with 90% or more first-pass frames. If it fails, stop and switch to Tell.

**Status (Dec 12): Gate C passed, simulated.** In the simulated room at 1 m, 10 of 10 trials delivered the full first screen exactly, and 99.3% of statement frames arrived first time (bar: 90%; worst trial 92.9%). Re-run Dec 16 under protocol v2: 10 of 10, 100% first time, 64.6 s median. `docs/BENCHMARKS.md` §9. Built and tested:
- `packages/transport-audio`:
  - the modem, built from the Phase 0 wrapper: one decoder in the deployment's DSS mode and protocol, captured in rate-scaled chunks (A11)
  - band-limited busy detection against an adaptive noise floor, with the device's own sound ignored for 600 ms after it plays
  - `AudioTransport` with a playback queue, `WebAudioIO` (AudioWorklet capture, microphone processing off), the screen wake lock, and the settings from `.env` (A12)
- `SharedAir`: a simulated medium on the virtual clock. Its tests run the transport over a perfect wire; `pnpm gate:c` runs it through the room model (speakers, microphones, reverberation, noise, clock drift between the devices), with both devices hearing each other and themselves.
- Both apps on sound:
  - The console has a "sound (speaker, mic)" transport, a microphone indicator, the link settings line and a "Copy log" button.
  - The phone uses sound by default. It starts on the "Start listening" tap, shows the microphone level, holds the wake lock and has "Copy log". `?transport=broadcast` keeps the Gate B setup.
- Integration test 4, promoted: Chromium plays the phone a recording of the real first screen through a fake microphone, and the phone renders it (`pnpm test:e2e`, project `phone-sound`).
- `docs/GATE_C.md`: the checklist for the run on real devices.

Found along the way:
- **A stall in the link.** At 44.1 kHz, the link's quiet wait could be left with a fraction of a millisecond below what a timer can represent, and it then re-armed a zero-length timer forever. The simulation found it (one trial ran out of memory); the wait now ends below 1 µs, with a regression test.
- **Status hidden by the reply.** Over sound, the phone's HELLO_ACK and ACK play for longer than the 3 s "Received …" flash, so the flash never showed. Flashes covered by sending now restart when the reply has played.
- **Reverberant rooms.** In a live room (RT60 0.8 s), AUDIBLE_FAST fails: the phone never decodes HELLO. ULTRASOUND_NORMAL completes there in 87 s (99.5 s with one NACK round; re-measured Dec 16 under protocol v2). The same pattern showed in the simulated Gate A.
- **The phone build** needs Vite's `runner` config loader, because its config reads the shared settings code; the `native` loader cannot resolve extensionless imports. Vite warns that `runner` goes away in Vite 9; we stay on Vite 8.

**Owner**
- Run Gate C on real devices with `docs/GATE_C.md` when a laptop and Android phone are available. The agent reads the two copied logs and records the result. Until then, Gate C stands as simulated.
- Decision, the protocol for a reverberant room. Default: keep AUDIBLE_FAST, and switch to `CICADA_PROTOCOL=ULTRASOUND_NORMAL` in `.env` (rebuild the phone) if the demo room echoes. The first screen then takes about 87 s instead of 65 s.

## Phase 5: Recovery, sessions and byte HUD

**Goal.** Make the link self-healing and the bytes measurable.

**Spec:** §9 (sessions, A5), §10 (JSON baseline), §12, §15 (HUD).

**Deliverables**
- NACK and selective retransmit over the air, with the lost-END rule.
- HELLO / HELLO_ACK with library and dictionary hashes, session adoption and persistence.
- Program-hash check (error `0x03`).
- `packages/bench`: the port of OpenUI's C1 converter and the JSON dictionary, plus a byte HUD on both screens (OpenUI raw, codec A, JSON raw, JSON deflated, effective rate, bytes the phone sent).
- **Dictionary v1 frozen.**

**Exit.** NACK recovery works over the air after covering the mic. HUD numbers match `pnpm bench` for the same screens (M10).

**Status (Dec 12): exit passed, simulated; dictionary freeze tooling built, freeze not applied.** Built and tested:
- **`packages/bench` and `pnpm bench` (M10).** The port of OpenUI's Thesys C1 converter (MIT notice kept), and one set of measures used by both HUDs and by the report, so the numbers cannot drift apart. The JSON baseline is the whole screen after each message, minified, deflated with a C1 dictionary built from full-screen programs only (A15). Reference screens: the first screen is 516 B in codec A against 735 B as deflated JSON (70%); the two demo patches are 77 B and 53 B against 808 B and 834 B (10% and 6%), because JSON has no patch form. `docs/bench-bytes.md`, `docs/BENCHMARKS.md` §10.
- **Byte HUD on both screens.** The console shows OpenUI raw, codec A, JSON raw and JSON deflated per message; the phone shows the bytes it received with the JSON size beside them, and all four in Details. A browser test checks both HUDs against `docs/bench-bytes.json`, number for number, after the first screen and after the clinic patch.
- **Persistence (§12).** The phone saves its program, session, library hash and typed form state after each message and on session adoption, and restores them on reload; state from a different build is dropped. A browser test reloads the phone mid-demo and gets the screen, the typed values and the session back. Reloading the page itself in airplane mode needs Phase 6's offline PWA.
- **Mic cover, simulated.** The simulated room can cover a microphone for a time window: about 40 dB off the room's sound, but not the microphone's own hiss. Covering the phone for one statement lost it in 3 of 3 trials, and all 3 recovered it exactly through one NACK round, 65.0 s median against 55.6 s uncovered (Dec 16, protocol v2: 74.9 s against 64.6 s; `docs/BENCHMARKS.md` §9). A transport test does the same over a perfect wire.
- **Dictionary freeze.** `pnpm dict:freeze` records the dictionary's hash in `packages/protocol/dict/frozen.json`; after that, `pnpm dict:build` refuses to write a different dictionary under the same id, and a test fails if the shipped one differs. Not applied yet: the dictionary is still built from the spec's three stand-in programs, because the model corpus is blocked on Nebius credits.

Found and fixed:
- **The phone's byte count and chips reset after a tap.** Any frame carrying the phone's own message number, including the laptop's ACK and RPC_RESULT, started a new message on the phone. Only statement and END frames from the laptop do now.
- **A cover that scales everything loses nothing.** ggwave ignores level, so a first version that also scaled the microphone's hiss decoded every frame. The model now keeps the hiss separate.

**Owner**
- Physical mic cover, when devices exist: cover the phone's mic during one statement, and confirm the NACK brings it back. The simulated version passed.
- Decision, dictionary freeze on Dec 16. Default: on Dec 16 the agent runs `pnpm dict:freeze` with whatever corpus exists. If Nebius credits arrived, that is the model corpus; if not, the stand-in, and the byte numbers in the submission say so.
- Decision, the first screen is over 45 s (A14): 57 s on AUDIBLE_FAST with no loss, against the §1 target. Default, following the §19 risk table: once the model corpus exists, tighten the prompt rules (fewer statements, shorter labels, fewer select options) and measure real first screens; the 45 s target stays. PACK is not built unless the owner approves it after that measurement. Alternative: accept about 60 s and change the target.

Already built in Phase 3: NACK and selective retransmit, the lost-END rule, HELLO and HELLO_ACK with both hashes, session adoption, and the program-hash check. This phase added persistence, the over-the-air exit (simulated) and the HUD comparison.

## Phase 6: Return path, patches and offline PWA

**Goal.** Close the loop from the phone back to the model, and make the phone fully offline.

**Spec:** §12 (persistence), §13, §14 demo flow, A10.

**Deliverables**
- `ACTION` frames from `onAction`.
- The RPC `toolProvider`: call ids, caching, a 2 s debounce, retries, and holding calls until the inbound message completes.
- Sender-side tool execution with `callKey` deduplication, result trimming and `RPC_RESULT`.
- Edit-mode patches merged on both sides.
- `vite-plugin-pwa` precache, installability and localStorage persistence (program, form state, session).
- Integration tests 2 and 3.

**Exit, Gate D.** `docs/DEMO.md` runs end to end once. If it fails on Dec 17: cut patches, and keep form, submit and NACK recovery.

**Owner**
- Decision, the demo's dropout moment (A10). Default: "Add a field for children under five" (a 3-statement patch), instead of "Change the title to Ward 5". Built with the default.
- Decision, every retransmission sounds different (A16): statements and tool calls switch encoding, control frames carry a copy number in `seq`. The frame layout is unchanged. Default: keep it. Without it, the simulated Gate D failed 4 of 8 trials.
- Install the receiver app on the phone while online, switch to airplane mode, and run `docs/DEMO.md` once. With the default hosting (the laptop, self-signed HTTPS), Chrome installs the app only with one flag or over a USB cable; `docs/DEMO.md` gives both. Phase 7's hosting alternative avoids this.

**Status (Dec 12): done, except the over-the-air run.**
- **Already built in Phase 3:** ACTION frames, the RPC tool provider with call ids and retries, holding outgoing frames while a message arrives, sender-side tool execution with `callKey` deduplication, and patches merged on both sides.
- **Phone tool calls:** read-only tools are cached by name and arguments and share a call in flight; the first call goes at once, re-runs wait 2 s and only the latest arguments are sent; mutations are never cached or delayed, and clear the cache when they succeed (`packages/link/src/phone.ts`).
- **Result trimming:** every tool result is cut to its output schema's fields, at most 5 rows, numbers to 1 decimal, before it goes on the air (`trimToolResult`). The per-tool field list is the output schema.
- **`@OpenUrl`** shows "Link saved for later" and sends nothing.
- **Offline app (M11):** `vite-plugin-pwa` precaches the whole phone build (about 3.5 MB, ggwave included); it is installable, and with the Phase 5 persistence it reopens in airplane mode with the screen, the typed values and the session. A browser test loads it offline (`apps/receiver/e2e/offline.spec.ts`).
- **Integration test 2** (patch keeps typed values) and **integration test 3** (Register creates exactly one household with 30% of frames lost and half duplicated) pass in the browser.
- **Gate D, in the browser:** the whole of `docs/DEMO.md` over the simulated channel, including the mic-cover moment (the console's **Lose statement** control), passes.
- **Gate D, simulated room:** `pnpm gate:d` runs the whole demo as sound. 8 of 8 trials pass at 1 m quiet, and 3 of 3 with people talking; about 116 s on the air. Report in `docs/bench-sim/gate-d.md`.
- **A16:** the simulated room showed identical copies failing identically (see the Owner decision above). Gate C was re-run with it.
- **The console's Reset** also restarts the demo data, so every rehearsal registers H-0042.
- **Sender fix found by integration 3:** a NACK heard twice cost a whole extra resend round, and resends already queued kept playing after the phone's ACK, holding up the phone's tool call until it timed out (7–12 in 100 under the test's conditions). Now a duplicate NACK is answered once and an ACK cancels the message's resends: 100 in 100 (`docs/BENCHMARKS.md` §11).

## Phase 7: Hardening and submission

**Goal.** Make the demo repeatable and ship the entry.

**Spec:** §15 polish, §16 physical matrix and demo acceptance, §18, §19.

**Deliverables**
- Screen polish (visual identity), replay files recorded from real Nebius runs, the held-out benchmark and the physical test matrix in `BENCHMARKS.md`.
- README (outline in §18, including "Spec deviations"), `PROTOCOL.md`, `DEMO.md`.
- Stretch S1 (codec B) only if Gate D passed by Dec 18 noon (see Owner).

**Exit.** Five consecutive full demo runs with no restart and no crash. Submission accepted; post live.

**Status (Dec 13).**
- Done: screen polish, the §19 hardening (replay fallback when the model fails, brevity check in the model benchmark, voice-processing warning), five consecutive demo runs in the browser (BENCHMARKS §12), README to the §18 outline, `docs/SUBMISSION.md`, and the physical matrix sheet (BENCHMARKS §13, not run).
- Visual identity: both screens now share `packages/look`, taken as a direction from the free "infra isoline" Framer template (dark navy, one cyan signal colour, upper-case mono labels, contour lines). The contours are drawn live from the sound level: they ripple out from the speaker on the console and from the top of the phone while it hears the laptop. The generated screens use OpenUI's dark theme with the same tokens. New dependencies: `@fontsource-variable/inter` and `@fontsource-variable/geist-mono` (SIL OFL 1.1), bundled so the phone has them offline.
- `pnpm dev` and `pnpm dev:replay` start the server, the console and the phone app together (`scripts/dev.mjs`).
- Waiting on the owner: replay files from real Nebius runs and the held-out benchmark (credits), the physical matrix and rehearsals (devices), the videos and the submission.

**Owner**
- Have a laptop and an Android phone with Chrome by Dec 18 (see Devices above).
- Run the physical test matrix (SPEC §16) and the rehearsals on the devices.
- Record the 1-minute and 2-minute videos, publish the X post, and submit on Burn The Chat.
- Decision, hosting. Decided (Dec 13): Vercel, project `cicada` in the `linoxbt1` team, built from Git with `pnpm vercel:build`. The laptop route still works for the venue. The owner sets `NEBIUS_API_KEY` in the project's environment variables; until then the hosted server replays the recordings.
- Decision, stretch S1. Default: skip it.

## Phase 8: Many phones, Wi-Fi and Bluetooth

**Goal.** One laptop serves a room of phones, by sound, Wi-Fi or Bluetooth. Asked for by the owner on Dec 14 ("add per-phone addressing so many phones work and build the connect by WiFi and Bluetooth"). Spec amendment A18.

**Deliverables**
- Protocol v2: the `peer` byte, `phones` in HELLO and END, the nonce in HELLO_ACK, ERROR ADDRESS_TAKEN (`packages/protocol`, `docs/PROTOCOL.md`).
- Link engines for many phones: roster, reply slots, per-phone NACK merging, missed phones, roll call (`packages/link`, `room.ts` for simulated rooms).
- Server: a conversation per phone, forked from the room's; a hub at `/api/link` for Wi-Fi; a Bluetooth GATT bridge behind `CICADA_BLE=1` (`apps/server/src/hub.ts`, `ble.ts`).
- Console: a roster with "Find phones", a "nearby" link with a QR code to join. Phone: its own address, "Use Bluetooth instead", `?transport=wifi`.

**Exit.** Several phones get the same screen; one phone's tap is answered on that phone only; Gates B, C and D and the earlier browser tests still pass.

**Status (Dec 14).**
- Built and tested on simulated sound, in-process and in real browsers:
  - Simulated channel, first screen, 20 seeds each (`pnpm bench:phones`, Dec 16): 1 phone at 30% loss 20/20 (103 s mean); 2 phones 19/20 (151 s); 3 phones 20/20 (201 s); 5 phones at 20% loss 20/20 (220 s). Replies spread over 2.5 s slots, so each extra phone costs time.
  - In-process (`apps/server/src/nearby.test.ts`): a real HTTP server and hub, two Wi-Fi phones and one Bluetooth phone through a fake radio; all three had the first screen in 0.12 s, and each tap reached the laptop with its own address.
  - Browser (`apps/receiver/e2e/nearby.spec.ts`): the console on "nearby" and two phones in separate browser profiles over Wi-Fi; both had the first screen in seconds, and one phone's Register brought the clinic table to that phone only while the other kept its own typed name.
- A tap is private only with two or more phones. With one phone, the room is that phone: the answer to its tap joins the room's screen and conversation, as before A18. Found by the full browser suite (Gate D and the soak measured the next update without the clinic table); both pass again.
- Not tested: Bluetooth on a real radio (this environment has none; the bridge is tested against a fake bleno and a fake Web Bluetooth), and Wi-Fi between real handsets.
- New dependencies: `ws` 8.23.2 and `@types/ws` (the hub), `qrcode-generator` 2.0.4 (the join code, MIT, no dependencies). Optional and not installed: `@stoprocent/bleno` (Bluetooth on the laptop, a native module).

**Owner**
- Decision, Bluetooth driver. Default: not a dependency. Bluetooth needs a native module that must compile on the laptop, and most demo runs won't use it. To turn it on: `pnpm --filter @cicada/server add @stoprocent/bleno`, then `CICADA_BLE=1 pnpm dev`. On Linux the server needs permission to use the adapter (`sudo setcap cap_net_raw+eip $(eval readlink -f $(which node))`); on macOS, allow Bluetooth for the terminal.
- Decision, several Bluetooth phones at once. Default: supported in the code, not promised. Whether one laptop accepts several Bluetooth phones at a time depends on its Bluetooth stack; Wi-Fi has no such limit (64 phones per room by default).
- Decision, which link the demo uses. Default: sound. The entry is "interfaces over sound"; Wi-Fi and Bluetooth are shown as "the same bytes, on whatever link is there".
- Hands-on, when devices are available: two phones on the laptop's hotspot (scan the console's code), then one phone by Bluetooth (`CICADA_BLE=1`).
- Known limit: the hosted site (Vercel) has no hub. Wi-Fi and Bluetooth need the laptop to run `pnpm dev`; the phone app installed from the hosted site can still use Bluetooth to such a laptop with airplane mode on and Bluetooth turned on.


## Audit fixes (Dec 15)

A full audit on Dec 15 (requirements, wiring, security, robustness) found issues in every layer. They are fixed in place; this section records what changed in behaviour and every decision taken with a default. Byte-level rules are in `docs/PROTOCOL.md`.

**Exactly-once and the link**
- The phone saves its next msgId and call id with its identity, and call keys carry the phone's nonce. Before, a reloaded phone restarted its counters, and the laptop handed it the cached result of an earlier call (in a test, Bob's tap got Amina's registration). The laptop forgets inbound messages after 2 minutes; the server's call cache keeps 512 results for 10 minutes and drops a failed call so a retry runs it again.
- A corrupted HELLO can no longer wipe the phone's screen: a new session must be confirmed by a second frame of it. One corrupted msgId no longer cuts an unfinished message short: the receiver switches message only after two frames of the new one.
- A19: END's repeats alternate a padded 8-byte form, and a NACK made without END lists the gaps below the highest statement heard. The re-run of the simulated Gate D found a phone that missed all 20 copies of one END (each had its own copy number) and so never learned how many statements to expect; that trial now completes. A link test reproduces it with a channel that drops every 7-byte END.
- A phone on another build is left out of the room instead of blocking the laptop for every phone. The receiver accepts frames up to 140 B whatever its own `frameMax`. Codec A refuses to inflate past 64 KB.

**Console**
- A dropped or stalled stream (60 s without data) ends the turn with an error instead of locking Send. Reset and Connect cancel the running turn. A failed link start is torn down and names the link. The model's "fix this statement" call times out after 30 s.
- The console sends the phone's program with every turn, so the server writes a patch against what the phone actually holds (it held its own copy before, which a restart or a second console made wrong). A turn the model cut off at its token limit says so on the console.

**Server**
- Request bodies are JSON only (415 otherwise) and at most 64 KB (413); tool arguments at most 4,000 characters.
- Rate limits per client and minute: 30 model turns, 120 tool calls, 20 resets (429 with `retry-after`). Decision, the limits. Default: those numbers. They are far above a demo's pace and far below what would run up a Nebius bill.
- Hosted (Vercel): each console gets its own demo registrations, keyed by its session id, so two visitors don't see each other's households; Reset clears only that console's. Error messages to the browser are generic when hosted; details stay in the function log.
- An empty model answer is an error, not a blank screen. At most 1,000 conversations are kept; the oldest idle ones go first. Ctrl-C closes the hub and the server cleanly.
- What the phone sends (button label, form values) is fenced in the prompt as data, `<phone-data>…</phone-data>`, and cannot close the fence. Someone typing "ignore your rules" into a name field gets a household named that.
- "Registered today" uses `CICADA_TZ` (an IANA zone such as `Africa/Lagos`) when set. Decision: default empty, the server's own zone, which is right on a laptop. On Vercel the zone is UTC; set `CICADA_TZ` in the project if the venue is not on UTC.

**Wi-Fi hub**
- The laptop role is accepted only from the laptop itself, the phone role only with the join key (made at server start, in the console's join URL and QR code), and every upgrade must be same-origin. Before, anyone on the same Wi-Fi could join the room or pose as the laptop.

**Phone**
- A new session starts with an empty form: an earlier visit's typed values no longer reappear in a different screen.
- A failed microphone start releases the microphone and the wake lock. Wi-Fi retries the hub every 3 s, so a phone opened before the laptop's server joins by itself.
- A link in a generated screen never navigates the phone away; it shows a toast.
- The phone page carries a Content-Security-Policy. It allows `unsafe-eval`, because ggwave's WebAssembly bindings build functions with `new Function` when they load; nothing is loaded from any other host.
- Decision, app updates. Default: the new version is downloaded in the background and used on the next launch (`registerType: "prompt"`); before, an update could reload the phone in the middle of a demo.
- Decision, offline cache size. Default: keep all 11 MB (about 1,700 files, mostly icon chunks the renderer loads lazily). Trimming it would make some screens fail offline, which is the case Cicada exists for.

- The laptop runs a different build (component library or dictionary): the phone shows a blocking notice saying so and how to fix it, and clears it when a matching laptop starts a session. Before, it showed one short error line that the next status update could hide.
- Both frame logs show a split statement's fragment number (`s4.1`), so fragments no longer look like duplicates.

**Prompt**
- "A first screen has at most 12 statements" now says "not counting `$variable` lines", matching the reference first screen (14 statements, 12 of them drawing). The model benchmark counts the same way.

**Accessibility and look**
- Dimmed text is `#7a8691` (5.3:1 on the background, WCAG AA); it was 3.2:1. The console announces its sync state and the turn log politely and its errors as alerts.
- The phone's home-screen icons use the signal cyan of the redesign; they were still green.

**Hosted site**
- Every response carries `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a `Permissions-Policy` limited to microphone, Bluetooth and the wake lock, and `Cross-Origin-Opener-Policy`.

**Dependencies**
- `zod` below 4.6.6 (pulled in by `@ag-ui/core`, which asks for zod 3) and `katex` below 0.18.2 have published advisories. Root `pnpm.overrides` lift both to patched versions; `pnpm audit --prod` reports none. The AG-UI code is not in any built page or the server bundle, so running it on zod 4 is untested and unused.

**Docs**
- Gate A is reported as "passed in the simulated room" wherever the data came from the simulator; `pnpm spike:report` now labels it itself. The real-air verdict needs devices.
- `.env.example`: the echoey-room fallback is `ULTRASOUND_NORMAL` (the Gate C finding), and `THESYS_API_KEY` is marked as not read: the Gateway fallback was not built. Decision: not building it. Default: the replay recordings cover a venue without internet; the Gateway would also drop `editMode`, tool calls and bindings (SPEC §6).
- The demo script's Register row said the phone shows "Registered, H-0042, Packs: 3". The reference screen's callout shows "Registered" and "Packs: 3"; the household id appears in the console's turn log. The script now says so, and the browser test checks the packs line on the phone.
- The multi-phone figures came from a script that was never committed. `pnpm bench:phones` now produces them (`docs/bench-sim/phones.md`).
