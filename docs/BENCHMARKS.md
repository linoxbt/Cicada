# Cicada benchmarks

Measured numbers only. Each section says how its numbers were produced so they can be repeated.

- **Gate A status:** pending. Everything that runs without air is built and passing; the over-the-air sweep (§3) needs a laptop and an Android phone.
- **Chosen setting:** not yet. `CICADA_PROTOCOL`, `CICADA_VOLUME` and `FRAME_MAX` are set from §3's results.
- **Model:** not yet chosen. The benchmark is built and tested, and it runs once the Nebius account exists (Phase 1, Owner). See §6.

## 1. Airtime (exact, no air needed)

Airtime is fixed by the waveform `ggwave.encode()` returns, so it is computed, not measured. The values are identical at 48 kHz and 44.1 kHz, and with DSS on or off. Source: `Modem.airtimeMs` in `scripts/audio-spike/gg.ts` (ggwave 0.4.0, Dec 11).

Airtime in ms for one transmission of N bytes:

| protocol | 1 B | 10 B | 20 B | 60 B | 120 B | 137 B | 140 B |
|---|---|---|---|---|---|---|---|
| NORMAL | 1,067 | 1,835 | 2,795 | 6,251 | 11,627 | 13,163 | 13,547 |
| FAST | 939 | 1,451 | 2,091 | 4,395 | 7,979 | 9,003 | 9,259 |
| FASTEST | 811 | 1,067 | 1,387 | 2,539 | 4,331 | 4,843 | 4,971 |

The ceiling at 100% success with the 150 ms gap is `bytes / (airtime + 150 ms)`, in B/s:

| protocol | 20 B | 60 B | 120 B |
|---|---|---|---|
| NORMAL | 6.8 | 9.4 | 10.2 |
| FAST | 8.9 | 13.2 | 14.8 |
| FASTEST | 13.0 | 22.3 | 26.8 |

The ultrasound protocols (`ULTRASOUND_NORMAL`, `_FAST`, `_FASTEST`) have exactly the same airtimes as their audible counterparts: the same frame structure, moved to a higher band. Choosing ultrasound costs no speed.

Every transmission has a fixed cost of about 0.8–1.1 s (the 1 B column). The spec's 9-statement first screen (143 B in total) therefore takes about 22 s on FAST, so one statement per frame stays (A1). At 20 B, NORMAL cannot reach Gate A's 8 B/s even at 100% success.

## 2. No-air baseline (ggwave alone)

Encode followed by decode in Node, with no speaker, microphone or room, so every loss here comes from ggwave itself. Each receiver listens to its own band only, as the spike page and Cicada do. Each cell is 40 seeded random frames, and the table shows frames not decoded. Reproduce with `pnpm spike:bench 40` (Dec 12).

| protocol | DSS | 20 B | 60 B | 100 B | 120 B | 140 B |
|---|---|---|---|---|---|---|
| NORMAL | off | 0 | 0 | 1/40 | 1/40 | 1/40 |
| NORMAL | on | 0 | 1/40 | 1/40 | 1/40 | 1/40 |
| FAST | off | 0 | 0 | 0 | 1/40 | 2/40 |
| FAST | on | 0 | 0 | 0 | 1/40 | 1/40 |
| FASTEST | off | 0 | 0 | 0 | 0 | 0 |
| FASTEST | on | 0 | 0 | 0 | 0 | 0 |
| ULTRASOUND_NORMAL | off | 0 | 0 | 1/40 | 2/40 | 2/40 |
| ULTRASOUND_NORMAL | on | 0 | 0 | 1/40 | 2/40 | 0 |
| ULTRASOUND_FAST | off | 0 | 0 | 1/40 | 2/40 | 2/40 |
| ULTRASOUND_FAST | on | 0 | 0 | 0 | 2/40 | 0 |
| ULTRASOUND_FASTEST | off | 0 | 0 | 0 | 0 | 0 |
| ULTRASOUND_FASTEST | on | 0 | 0 | 0 | 0 | 0 |

Wrong decodes: 0 out of 2,400 frames. When ggwave fails, it returns nothing rather than wrong bytes.

The losses depend on the payload, not only its size: an earlier run with different random bytes lost nothing at NORMAL + DSS, 60 B. Read each cell as "about 0–5%", not as an exact rate.

**Effect on Gate A.**
- NORMAL and FAST, in both bands, lose up to 1 frame in 20 above 60 B even in a perfect channel. That is already up to half of a 95% budget, so `FRAME_MAX` points towards 60 B unless the over-the-air results show otherwise.
- FASTEST lost nothing in either band at any size.
- Ultrasound behaves like audible in software. Whether laptop speakers and phone microphones reproduce it well enough is a hardware question that only the over-the-air test answers.

## 3. Over the air (Gate A)

### Procedure (owner, about 1 hour)

1. On the laptop: `pnpm install`, then `pnpm spike`. Note the `Network:` URL it prints, for example `https://192.168.1.20:5173/audio-spike.html`.
2. Open that URL on the laptop and on the Android phone (Chrome), both on the same Wi-Fi. Accept the self-signed certificate warning once on each device.
3. On both devices, open **Self-test** and run it. It must report 0 wrong. Note the sample rate on the env line; the page adapts its chunk size to it.
4. Fill in the labels on both devices before each run: device, distance as `1m`, `0.5m` or `2m`, and room as `quiet` or `talk`. The report reads distance and room from these labels, so use the same spelling every time.
5. Phone: **Receive → Start listening**, and allow the microphone. Keep the screen on and the phone face up.
6. Laptop: set the volume to about 80%, then **Send → Start sweep**.
   - The defaults (3 protocols × 20/60/120 B × 20 frames, plus the 0–255 pair) take about 16 minutes per run.
   - The page shows the exact estimate before it starts.
7. When the sweep ends, download both CSVs on the phone (**Summary CSV** and **Frames CSV**) and the **Sent CSV** on the laptop. Put them in `docs/bench/` named `<date>-<distance>-<room>-dss-<on|off>-*.csv`. The names are for people; the report tells the files apart by their header row.
8. Runs, in order:
   - 1 m, quiet, DSS off: full sweep
   - 1 m, quiet, DSS on: full sweep
   - the best two settings from those runs only, at 0.5 m quiet, at 2 m quiet, and at 1 m with background talk (a few minutes each)
9. Only if no audible setting reaches 95% at 1 m (the Dec 13 retry, SPEC §21):
   - Phone: set **Listen for** to **Ultrasound** before **Start listening**. The receiver hears one band at a time.
   - Laptop: on **Send**, tick the three **Ultra** protocols and untick the audible ones. They are off by default.
   - Repeat the two 1 m runs (DSS off, then on). Ultrasound is inaudible, so check that the phone's level meter moves before trusting a run with no frames.
   - Many laptop speakers and some phone microphones roll off above 15 kHz. A run where the phone hears no frames at all means the hardware can't carry the band, not that the settings are wrong.
10. Turn the CSVs into the verdict with `pnpm spike:report` (below).

What to expect on the phone:
- The receiver runs a plain decoder and a DSS decoder side by side, so it needs no settings.
- The decoder whose DSS mode doesn't match the sender's turns each frame into scrambled bytes. The page counts these as "scrambled copies (expected, ignored)".
- Only lines under "Corrupted decodes" indicate real damage.

### Results and decision

`pnpm spike:report` writes this part. It reads every CSV in `docs/bench/`:
- the phone's summary CSVs give what was heard;
- the laptop's sent CSVs add back, at 0%, the settings the phone heard nothing of, which its summary leaves out.

It counts byte-exact frames only, pools repeated runs of one setting at the same distance and room, and applies the rule (SPEC §11): the best effective B/s among random-payload settings at 1 m in the quiet room, with at least 95% success over at least 20 frames. **Effective B/s** = frame bytes × success ÷ (airtime + gap). Gate A passes if the winner reaches 8 B/s. The background-talk runs only cover the two best settings, so they are listed but not used to choose. The script exits 0 on a pass and 2 on a fail, and `--dry-run` prints without writing.

<!-- spike:report:start -->
Not run yet: no over-the-air CSVs in `docs/bench/`.
<!-- spike:report:end -->

## 3b. Simulated over the air

The owner has no laptop-and-phone pair for the §3 procedure, so the agent ran the same procedure through a simulated acoustic channel (`pnpm spike:sim`, code in `scripts/audio-sim/`). It uses the spike's own frames, the page's 150 ms gap, and one decoder per run in a fixed band and DSS mode, as the production receiver will (A11, A12). The decoder is fed the capture worklet's chunk sizes. The CSVs it writes are in `docs/bench-sim/`, in the page's own format.

**What the channel models**, each step with its assumption:

| step | model | assumption (typical / weak) |
|---|---|---|
| Laptop speaker | high-pass, treble shelf, 4th-order low-pass | 250 Hz / 400 Hz; −6 dB above 10 kHz / −10 dB above 8 kHz; 18 kHz / 14 kHz |
| Loudness | signal level at 1 m | 48 / 42 dB SPL: ggwave at volume 25 is 24 dB under full scale (measured), and a laptop at 80% plays full scale at about 68–75 dB SPL at 1 m |
| Room | image-source model of a 5 × 4 × 2.7 m room, every reflection within 1.2 × RT60, walls tuned until the simulated room measures its RT60 | RT60 0.5 s (living room); also 0.3 s (dry) and 0.8 s (live) |
| Distance | laptop and phone on one table | 0.5, 1 and 2 m |
| Background | pink noise, or speech-shaped babble with syllable-rate swings | 35 dB SPL quiet room / 55 dB SPL people talking |
| Phone microphone | band-pass and self-noise; 94 dB SPL reads as −26 dBFS | 100 Hz–20 kHz, 29 dB SPL hiss / roll-off from 16 kHz, 32 dB SPL |
| Clocks | resampled by the two devices' crystal mismatch, and to 44.1 kHz where the phone runs at that rate | 40 / 100 ppm |

**What it cannot tell.** The exact response of a particular laptop and phone; distortion at high volume; a hand, a body or furniture between the devices; Chrome's audio path. The level-sweep table gives each setting's margin in dB, so a reader can judge how far the result holds if the real devices are quieter or the room louder than assumed. A real over-the-air run (§3) still overrides everything here. Gate C (Phase 4) and the demo need real devices in any case.

**Checks on the simulator itself** (`scripts/audio-sim/dsp.test.ts`):
- FFT against a direct DFT, and convolution against direct summation
- filter gains at known frequencies
- resampling: pitch and level kept, and a 100 ppm clock shift measured as 100 ppm
- noise spectra
- the room's direct path at the right delay and gain, and its measured RT60
- with the channel bypassed, all 20 frames decode

### Simulated Gate A

<!-- spike:report:sim:start -->
Not run yet.
<!-- spike:report:sim:end -->

### Simulated conditions, best settings and margins

<!-- spike:report:sim-levels:start -->
Not run yet.
<!-- spike:report:sim-levels:end -->

## 4. Facts that shaped the code (A11)

Found while building the spike, Dec 11–12, in Node and headless Chromium:

- **Capture chunk size.** At capture rates other than 48 kHz, ggwave decodes only when it is fed `samplesPerFrame × rate / 48000` samples at a time (941 at 44.1 kHz). Fixed 1,024-sample chunks decode nothing at 44.1 kHz.
- **Instance limit.** A 5th live ggwave instance aborts the whole WebAssembly module, unrecoverably. The wrapper refuses it with a normal error.
- **DSS mismatch.** A decoder in the wrong DSS mode turns almost every frame into scrambled bytes of the right length, and ggwave's own error correction accepts them (180 cross-mode trials: 177 scrambled, 3 not decoded). Only the CRC-8 stops them, and it lets about 1 in 256 through. The production receiver must run exactly one decoder, in the DSS mode fixed by `CICADA_PROTOCOL`.
- **Signed output.** `decode()` returns a signed `Int8Array`, so the wrapper views it as `Uint8Array`.
- **No length check.** `encode()` accepts more than 140 bytes without an error, so the wrapper enforces the limit.
- **Listen to one band.** Each extra protocol a decoder listens for costs reliability. Frames lost in no-air runs (60–140 B, 1,920 frames): listening to the sending protocol only, 27; to its band (three protocols), 27; to all six protocols, 36. So each receiver listens to one band, and the spike page has a band selector. With two bands, a plain and a DSS decoder each, the page uses exactly ggwave's limit of four instances.

## 5. Test coverage

| check | command | result (Dec 12) |
|---|---|---|
| Unit tests: spike 70 (frame format, CRC-8, statistics, WAV writer, ggwave in both bands at 48 and 44.1 kHz, the Gate A report), library 15, server 35 (tools, prompt, validation, model call over HTTP), benchmark scoring 9 | `pnpm test` | 129 passed |
| Chromium with a fake microphone: self-test of all 48 protocol × DSS × size rows, receive of a recorded sweep (plain and DSS), send, ultrasound band selector and send | `pnpm test:e2e` | 4 passed |
| Type check (strict) | `pnpm typecheck` | clean |
| Production build | `pnpm spike:build` | builds to `dist/audio-spike/`, with the AudioWorklet as a separate file |

## 6. Model choice (Phase 1, M2)

`pnpm bench:models` sends the 10 prompts (SPEC §14) to Nebius models with exactly the server's first-turn request:
- the generated system prompt with the four tools
- temperature 0.2
- at most 900 output tokens

It cleans and validates each answer with the server's own code (`apps/server/src/prompt.ts`, `validate.ts`), and ranks the models.

**Clean program:** non-empty, has a root, zero non-warning parser errors, and every `Query`/`Mutation` names one of the four tools. The tool-name check is stricter than SPEC §5, because an invented tool fails at runtime with `tool-not-found`.

**Ranking (SPEC §5):** fewest unclean programs (as a rate), then fewest output tokens.

**Acceptance (M2):** every prompt is clean at least 9 times in 10, so the winner needs 10 runs per prompt.

### Procedure

1. `pnpm bench:models --list` to see the model ids on the account.
2. Screening: `pnpm bench:models --models <a>,<b>,<c> --runs 3`. That is 90 calls, with candidates from SPEC §5: a DeepSeek V3, a Llama 3.3 70B Instruct and a Qwen instruct model.
3. Acceptance: `pnpm bench:models --models <winner> --runs 10`. That is 100 calls.
4. Set `NEBIUS_MODEL` in `.env` and copy the acceptance table here.

Every answer is kept in `docs/bench/models-<time>.jsonl`. Phase 2 reuses these answers for the corpus.

### Results

Not run yet.
