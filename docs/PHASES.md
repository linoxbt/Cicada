# Cicada build phases

This file splits [SPEC.md](SPEC.md) into eight phases, 0 to 7. They follow the build plan in SPEC §17 and the rules in §20. Each phase ends at a gate: the next phase starts only after the gate passes, or after the owner decides what to do about a failure. Gates A and C are hard stops: if either fails, stop and ask (§20 rule 13).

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

---

## Phase 0: Audio spike

**Goal.** Prove that ggwave can move binary frames between a laptop and an Android phone through the air. Pick the protocol, DSS setting, volume and `FRAME_MAX` with the best effective bytes per second at 95% or better success. Nothing else is built until the results are in `docs/BENCHMARKS.md` (§20 rule 1).

**Spec:** §11 "Dec 12 audio spike", §1 success bar, §16 integration test 4, §21.

**Deliverables**
- `scripts/audio-spike.html`, a standalone page with no framework, served over HTTPS on the LAN by `pnpm spike`. The same page runs on both devices and has:
  - a send mode that sweeps protocols (Normal, Fast, Fastest), DSS on or off, frame sizes (20, 60 and 120 bytes) and volume, sending 20 tagged, CRC-checked binary frames per setting
  - a binary-safety pair covering all 256 byte values
  - a receive mode using the §11 capture path (`getUserMedia` with the three processing flags off, AudioWorklet chunks of `samplesPerFrame × rate / 48 kHz` samples, A11) that counts decodes, CRC passes and exact payload matches per setting, and exports a CSV
  - a self-test that encodes and decodes inside the page with no audio, to prove the WebAssembly bindings work on that device
- Unit tests for the spike's frame format, CRC-8 and statistics.
- A Node encode→decode test through ggwave (an early version of integration test 4).
- A browser end-to-end test: Chromium's fake microphone plays a recorded sweep, and the receive page must decode all of it.
- `docs/BENCHMARKS.md`: the Node airtime table, the run procedure, and the tables the over-the-air results go into.

**Exit, Gate A.** 95% or better frame success at 1 m with some protocol, and at least 8 B/s effective. `CICADA_PROTOCOL`, `CICADA_VOLUME` and `FRAME_MAX` are set from the results. If it fails, retry on Dec 13 morning with DSS, smaller frames or ultrasound. Still failing by the end of Dec 13: stop and switch to Tell.

**Status (Dec 12).** Everything that runs without air is built and passing: 33 unit tests, 3 Chromium fake-mic tests, and the no-air benchmark. The over-the-air sweep is waiting on the owner (procedure in `docs/BENCHMARKS.md`).

**Who runs what.** The coding agent builds and tests everything that runs without air. The owner runs the physical sweep with a laptop and an Android phone, because a cloud container has no speaker or microphone.

## Phase 1: Workspace, library and model choice

**Goal.** Set up the pnpm monorepo skeleton, the single component library, the generated system prompt, and a measured model choice.

**Spec:** §5, §6, §7, §14 (prompts and tools), §16 M2.

**Deliverables**
- pnpm workspace with `apps/{server,sender,receiver}` and `packages/{library,protocol,transport,transport-audio,bench}` as empty, buildable packages. Shared strict `tsconfig`, vitest, `.env.example`, `pnpm gen`, `pnpm test`.
- `packages/library`: `cicadaLibrary`, the trimmed `openuiLibrary` (A4), and `promptOptions` with the two examples as `toolExamples`. Also the library hash (version plus SHA-256 of the JSON Schema).
- `pnpm gen`: `openui generate` writes `generated/system-prompt.txt` and `.spec.json`.
- `TOOL_SPECS` for the four tools (A3). Tool implementations and seed data live in `apps/server/src/tools.ts` and `store.ts`, with Zod validation and the H-0042 counter.
- `scripts/bench-models.ts`: runs the 10 prompts against three Nebius candidates and records parse errors (non-warning) and output tokens. Needs `NEBIUS_API_KEY`.

**Exit.** The library parses Examples 1 and 2 with zero errors in a test, and the prompt regenerates deterministically. The model is chosen and recorded in `docs/BENCHMARKS.md` (M2's acceptance: at least 9/10 clean parses per prompt).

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

## Phase 7: Hardening and submission

**Goal.** Make the demo repeatable and ship the entry.

**Spec:** §15 polish, §16 physical matrix and demo acceptance, §18, §19.

**Deliverables**
- Screen polish (visual identity), replay files recorded from real Nebius runs, the held-out benchmark and the physical test matrix in `BENCHMARKS.md`.
- README (outline in §18, including "Spec deviations"), `PROTOCOL.md`, `DEMO.md`.
- Owner tasks: the 1-minute and 2-minute videos, the X post and the Burn The Chat submission.
- Stretch S1 (codec B) only if Gate D passed by Dec 18 noon and the owner approves.

**Exit.** Five consecutive full demo runs with no restart and no crash. Submission accepted; post live.
