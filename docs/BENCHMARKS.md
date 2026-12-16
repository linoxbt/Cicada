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

### Reading the results (Dec 12)

- **Simulated Gate A passes.** AUDIBLE_FAST, 120 B, DSS on: 100% at 1 m in the living room, 14.8 B/s, nearly twice Gate A's 8 B/s. It needs 36 dB SPL at 1 m, so it has 12 dB of margin under the typical laptop's 48 dB. It also held 100% at 0.5 m and 2 m, with background talk, on the weak devices and on a 44.1 kHz phone.
- **Echo matters more than noise or distance.** The same setting falls to 0% in the live room (RT60 0.8 s: hard floors, bare walls), while background talk at 55 dB barely touches it. The shorter a protocol's tones, the worse it copes with echo:
  - AUDIBLE_FASTEST fails in the ordinary living room whatever the volume. The level sweep never gets it to 95%, even at 54 dB SPL.
  - AUDIBLE_FAST fails in the live room.
  - AUDIBLE_NORMAL holds at least 90% everywhere.
- **Fallback for hard rooms:** AUDIBLE_NORMAL, 60 B, at least 95% in all eight conditions, at 9.4 B/s. That still clears Gate A, and switching is an `.env` change.
- **Ultrasound** copes with echo better in this model. It's the only band whose NORMAL protocol held 100% in the live room. But it fails completely on a speaker that rolls off at 14 kHz, and real rooms absorb high frequencies more than this model does. It stays the Dec 13 fallback, not the default.
- **Never a wrong decode:** 0 frames passed the CRC with wrong bytes, across the 5,760 frames of the condition runs.
- **For the demo:** use a furnished room (sofa, curtains, carpet), not a kitchen or hallway, and keep the phone within about 1 m.

### Simulated Gate A

<!-- spike:report:sim:start -->
Generated by `pnpm spike:report` on 2026-12-12 from 32 files in `docs/bench-sim/` (16 summary, 16 sent). Success counts byte-exact frames only. Repeated runs of a setting at the same distance and room are pooled.

- 34 settings the phone never heard were added from the sent logs at 0%.

#### Results

| distance | room | protocol | DSS | kind | bytes | vol | runs | exact / sent | success | effective B/s |
|---|---|---|---|---|---|---|---|---|---|---|
| 0.5m | quiet | AUDIBLE_NORMAL | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 0.5m | quiet | AUDIBLE_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 0.5m | quiet | AUDIBLE_NORMAL | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 0.5m | quiet | AUDIBLE_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 0.5m | quiet | AUDIBLE_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 0.5m | quiet | AUDIBLE_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 0.5m | quiet | AUDIBLE_FAST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 0.5m | quiet | AUDIBLE_FAST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 0.5m | quiet | AUDIBLE_FAST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 0.5m | quiet | AUDIBLE_FAST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 0.5m | quiet | AUDIBLE_FAST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 0.5m | quiet | AUDIBLE_FAST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 0.5m | quiet | AUDIBLE_FASTEST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 13.0 |
| 0.5m | quiet | AUDIBLE_FASTEST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 22.3 |
| 0.5m | quiet | AUDIBLE_FASTEST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 26.8 |
| 0.5m | quiet | AUDIBLE_FASTEST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 13.0 |
| 0.5m | quiet | AUDIBLE_FASTEST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 22.3 |
| 0.5m | quiet | AUDIBLE_FASTEST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 26.8 |
| 0.5m | quiet | ULTRASOUND_NORMAL | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 0.5m | quiet | ULTRASOUND_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 0.5m | quiet | ULTRASOUND_NORMAL | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 0.5m | quiet | ULTRASOUND_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 0.5m | quiet | ULTRASOUND_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 0.5m | quiet | ULTRASOUND_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 0.5m | quiet | ULTRASOUND_FAST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 0.5m | quiet | ULTRASOUND_FAST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 0.5m | quiet | ULTRASOUND_FAST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 0.5m | quiet | ULTRASOUND_FAST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 0.5m | quiet | ULTRASOUND_FAST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 0.5m | quiet | ULTRASOUND_FAST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 0.5m | quiet | ULTRASOUND_FASTEST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 13.0 |
| 0.5m | quiet | ULTRASOUND_FASTEST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 22.3 |
| 0.5m | quiet | ULTRASOUND_FASTEST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 26.8 |
| 0.5m | quiet | ULTRASOUND_FASTEST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 13.0 |
| 0.5m | quiet | ULTRASOUND_FASTEST | on | random | 60 | 25 | 1 | 19 / 20 | 95.0% | 21.2 |
| 0.5m | quiet | ULTRASOUND_FASTEST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 26.8 |
| 1m | 44.1 kHz phone | AUDIBLE_NORMAL | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | 44.1 kHz phone | AUDIBLE_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | 44.1 kHz phone | AUDIBLE_NORMAL | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | 44.1 kHz phone | AUDIBLE_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | 44.1 kHz phone | AUDIBLE_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | 44.1 kHz phone | AUDIBLE_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | 44.1 kHz phone | AUDIBLE_FAST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | 44.1 kHz phone | AUDIBLE_FAST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | 44.1 kHz phone | AUDIBLE_FAST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | 44.1 kHz phone | AUDIBLE_FAST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | 44.1 kHz phone | AUDIBLE_FAST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | 44.1 kHz phone | AUDIBLE_FAST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | 44.1 kHz phone | AUDIBLE_FASTEST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 13.0 |
| 1m | 44.1 kHz phone | AUDIBLE_FASTEST | off | random | 60 | 25 | 1 | 7 / 20 | 35.0% | 7.8 |
| 1m | 44.1 kHz phone | AUDIBLE_FASTEST | off | random | 120 | 25 | 1 | 7 / 20 | 35.0% | 9.4 |
| 1m | 44.1 kHz phone | AUDIBLE_FASTEST | on | random | 20 | 25 | 1 | 7 / 20 | 35.0% | 4.6 |
| 1m | 44.1 kHz phone | AUDIBLE_FASTEST | on | random | 60 | 25 | 1 | 5 / 20 | 25.0% | 5.6 |
| 1m | 44.1 kHz phone | AUDIBLE_FASTEST | on | random | 120 | 25 | 1 | 3 / 20 | 15.0% | 4.0 |
| 1m | 44.1 kHz phone | ULTRASOUND_NORMAL | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | 44.1 kHz phone | ULTRASOUND_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | 44.1 kHz phone | ULTRASOUND_NORMAL | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | 44.1 kHz phone | ULTRASOUND_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | 44.1 kHz phone | ULTRASOUND_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | 44.1 kHz phone | ULTRASOUND_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | 44.1 kHz phone | ULTRASOUND_FAST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | 44.1 kHz phone | ULTRASOUND_FAST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | 44.1 kHz phone | ULTRASOUND_FAST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | 44.1 kHz phone | ULTRASOUND_FAST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | 44.1 kHz phone | ULTRASOUND_FAST | on | random | 60 | 25 | 1 | 19 / 20 | 95.0% | 12.5 |
| 1m | 44.1 kHz phone | ULTRASOUND_FAST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | 44.1 kHz phone | ULTRASOUND_FASTEST | off | random | 20 | 25 | 1 | 19 / 20 | 95.0% | 12.4 |
| 1m | 44.1 kHz phone | ULTRASOUND_FASTEST | off | random | 60 | 25 | 1 | 14 / 20 | 70.0% | 15.6 |
| 1m | 44.1 kHz phone | ULTRASOUND_FASTEST | off | random | 120 | 25 | 1 | 15 / 20 | 75.0% | 20.1 |
| 1m | 44.1 kHz phone | ULTRASOUND_FASTEST | on | random | 20 | 25 | 1 | 18 / 20 | 90.0% | 11.7 |
| 1m | 44.1 kHz phone | ULTRASOUND_FASTEST | on | random | 60 | 25 | 1 | 15 / 20 | 75.0% | 16.7 |
| 1m | 44.1 kHz phone | ULTRASOUND_FASTEST | on | random | 120 | 25 | 1 | 13 / 20 | 65.0% | 17.4 |
| 1m | dry room | AUDIBLE_NORMAL | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | dry room | AUDIBLE_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | dry room | AUDIBLE_NORMAL | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | dry room | AUDIBLE_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | dry room | AUDIBLE_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | dry room | AUDIBLE_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | dry room | AUDIBLE_FAST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | dry room | AUDIBLE_FAST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | dry room | AUDIBLE_FAST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | dry room | AUDIBLE_FAST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | dry room | AUDIBLE_FAST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | dry room | AUDIBLE_FAST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | dry room | AUDIBLE_FASTEST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 13.0 |
| 1m | dry room | AUDIBLE_FASTEST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 22.3 |
| 1m | dry room | AUDIBLE_FASTEST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 26.8 |
| 1m | dry room | AUDIBLE_FASTEST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 13.0 |
| 1m | dry room | AUDIBLE_FASTEST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 22.3 |
| 1m | dry room | AUDIBLE_FASTEST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 26.8 |
| 1m | dry room | ULTRASOUND_NORMAL | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | dry room | ULTRASOUND_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | dry room | ULTRASOUND_NORMAL | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | dry room | ULTRASOUND_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | dry room | ULTRASOUND_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | dry room | ULTRASOUND_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | dry room | ULTRASOUND_FAST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | dry room | ULTRASOUND_FAST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | dry room | ULTRASOUND_FAST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | dry room | ULTRASOUND_FAST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | dry room | ULTRASOUND_FAST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | dry room | ULTRASOUND_FAST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | dry room | ULTRASOUND_FASTEST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 13.0 |
| 1m | dry room | ULTRASOUND_FASTEST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 22.3 |
| 1m | dry room | ULTRASOUND_FASTEST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 26.8 |
| 1m | dry room | ULTRASOUND_FASTEST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 13.0 |
| 1m | dry room | ULTRASOUND_FASTEST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 22.3 |
| 1m | dry room | ULTRASOUND_FASTEST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 26.8 |
| 1m | live room | AUDIBLE_NORMAL | off | random | 20 | 25 | 1 | 18 / 20 | 90.0% | 6.1 |
| 1m | live room | AUDIBLE_NORMAL | off | random | 60 | 25 | 1 | 19 / 20 | 95.0% | 8.9 |
| 1m | live room | AUDIBLE_NORMAL | off | random | 120 | 25 | 1 | 18 / 20 | 90.0% | 9.2 |
| 1m | live room | AUDIBLE_NORMAL | on | random | 20 | 25 | 1 | 18 / 20 | 90.0% | 6.1 |
| 1m | live room | AUDIBLE_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | live room | AUDIBLE_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | live room | AUDIBLE_FAST | off | random | 20 | 25 | 1 | 7 / 20 | 35.0% | 3.1 |
| 1m | live room | AUDIBLE_FAST | off | random | 60 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | live room | AUDIBLE_FAST | off | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | live room | AUDIBLE_FAST | on | random | 20 | 25 | 1 | 10 / 20 | 50.0% | 4.5 |
| 1m | live room | AUDIBLE_FAST | on | random | 60 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | live room | AUDIBLE_FAST | on | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | live room | AUDIBLE_FASTEST | off | random | 20 | 25 | 1 | 1 / 20 | 5.0% | 0.7 |
| 1m | live room | AUDIBLE_FASTEST | off | random | 60 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | live room | AUDIBLE_FASTEST | off | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | live room | AUDIBLE_FASTEST | on | random | 20 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | live room | AUDIBLE_FASTEST | on | random | 60 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | live room | AUDIBLE_FASTEST | on | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | live room | ULTRASOUND_NORMAL | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | live room | ULTRASOUND_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | live room | ULTRASOUND_NORMAL | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | live room | ULTRASOUND_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | live room | ULTRASOUND_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | live room | ULTRASOUND_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | live room | ULTRASOUND_FAST | off | random | 20 | 25 | 1 | 14 / 20 | 70.0% | 6.2 |
| 1m | live room | ULTRASOUND_FAST | off | random | 60 | 25 | 1 | 17 / 20 | 85.0% | 11.2 |
| 1m | live room | ULTRASOUND_FAST | off | random | 120 | 25 | 1 | 16 / 20 | 80.0% | 11.8 |
| 1m | live room | ULTRASOUND_FAST | on | random | 20 | 25 | 1 | 18 / 20 | 90.0% | 8.0 |
| 1m | live room | ULTRASOUND_FAST | on | random | 60 | 25 | 1 | 17 / 20 | 85.0% | 11.2 |
| 1m | live room | ULTRASOUND_FAST | on | random | 120 | 25 | 1 | 5 / 20 | 25.0% | 3.7 |
| 1m | live room | ULTRASOUND_FASTEST | off | random | 20 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | live room | ULTRASOUND_FASTEST | off | random | 60 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | live room | ULTRASOUND_FASTEST | off | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | live room | ULTRASOUND_FASTEST | on | random | 20 | 25 | 1 | 2 / 20 | 10.0% | 1.3 |
| 1m | live room | ULTRASOUND_FASTEST | on | random | 60 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | live room | ULTRASOUND_FASTEST | on | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | quiet | AUDIBLE_NORMAL | off | random | 20 | 25 | 1 | 19 / 20 | 95.0% | 6.5 |
| 1m | quiet | AUDIBLE_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | quiet | AUDIBLE_NORMAL | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | quiet | AUDIBLE_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | quiet | AUDIBLE_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | quiet | AUDIBLE_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | quiet | AUDIBLE_FAST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | quiet | AUDIBLE_FAST | off | random | 60 | 25 | 1 | 19 / 20 | 95.0% | 12.5 |
| 1m | quiet | AUDIBLE_FAST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | quiet | AUDIBLE_FAST | on | random | 20 | 25 | 1 | 19 / 20 | 95.0% | 8.5 |
| 1m | quiet | AUDIBLE_FAST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | quiet | AUDIBLE_FAST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | quiet | AUDIBLE_FASTEST | off | random | 20 | 25 | 1 | 15 / 20 | 75.0% | 9.8 |
| 1m | quiet | AUDIBLE_FASTEST | off | random | 60 | 25 | 1 | 10 / 20 | 50.0% | 11.2 |
| 1m | quiet | AUDIBLE_FASTEST | off | random | 120 | 25 | 1 | 5 / 20 | 25.0% | 6.7 |
| 1m | quiet | AUDIBLE_FASTEST | on | random | 20 | 25 | 1 | 10 / 20 | 50.0% | 6.5 |
| 1m | quiet | AUDIBLE_FASTEST | on | random | 60 | 25 | 1 | 4 / 20 | 20.0% | 4.5 |
| 1m | quiet | AUDIBLE_FASTEST | on | random | 120 | 25 | 1 | 5 / 20 | 25.0% | 6.7 |
| 1m | quiet | ULTRASOUND_NORMAL | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | quiet | ULTRASOUND_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | quiet | ULTRASOUND_NORMAL | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | quiet | ULTRASOUND_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | quiet | ULTRASOUND_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | quiet | ULTRASOUND_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | quiet | ULTRASOUND_FAST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | quiet | ULTRASOUND_FAST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | quiet | ULTRASOUND_FAST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | quiet | ULTRASOUND_FAST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | quiet | ULTRASOUND_FAST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | quiet | ULTRASOUND_FAST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | quiet | ULTRASOUND_FASTEST | off | random | 20 | 25 | 1 | 19 / 20 | 95.0% | 12.4 |
| 1m | quiet | ULTRASOUND_FASTEST | off | random | 60 | 25 | 1 | 14 / 20 | 70.0% | 15.6 |
| 1m | quiet | ULTRASOUND_FASTEST | off | random | 120 | 25 | 1 | 12 / 20 | 60.0% | 16.1 |
| 1m | quiet | ULTRASOUND_FASTEST | on | random | 20 | 25 | 1 | 15 / 20 | 75.0% | 9.8 |
| 1m | quiet | ULTRASOUND_FASTEST | on | random | 60 | 25 | 1 | 14 / 20 | 70.0% | 15.6 |
| 1m | quiet | ULTRASOUND_FASTEST | on | random | 120 | 25 | 1 | 17 / 20 | 85.0% | 22.8 |
| 1m | talk | AUDIBLE_NORMAL | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | talk | AUDIBLE_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | talk | AUDIBLE_NORMAL | off | random | 120 | 25 | 1 | 19 / 20 | 95.0% | 9.7 |
| 1m | talk | AUDIBLE_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | talk | AUDIBLE_NORMAL | on | random | 60 | 25 | 1 | 19 / 20 | 95.0% | 8.9 |
| 1m | talk | AUDIBLE_NORMAL | on | random | 120 | 25 | 1 | 18 / 20 | 90.0% | 9.2 |
| 1m | talk | AUDIBLE_FAST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | talk | AUDIBLE_FAST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | talk | AUDIBLE_FAST | off | random | 120 | 25 | 1 | 19 / 20 | 95.0% | 14.0 |
| 1m | talk | AUDIBLE_FAST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | talk | AUDIBLE_FAST | on | random | 60 | 25 | 1 | 19 / 20 | 95.0% | 12.5 |
| 1m | talk | AUDIBLE_FAST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | talk | AUDIBLE_FASTEST | off | random | 20 | 25 | 1 | 14 / 20 | 70.0% | 9.1 |
| 1m | talk | AUDIBLE_FASTEST | off | random | 60 | 25 | 1 | 10 / 20 | 50.0% | 11.2 |
| 1m | talk | AUDIBLE_FASTEST | off | random | 120 | 25 | 1 | 8 / 20 | 40.0% | 10.7 |
| 1m | talk | AUDIBLE_FASTEST | on | random | 20 | 25 | 1 | 5 / 20 | 25.0% | 3.3 |
| 1m | talk | AUDIBLE_FASTEST | on | random | 60 | 25 | 1 | 8 / 20 | 40.0% | 8.9 |
| 1m | talk | AUDIBLE_FASTEST | on | random | 120 | 25 | 1 | 2 / 20 | 10.0% | 2.7 |
| 1m | talk | ULTRASOUND_NORMAL | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | talk | ULTRASOUND_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | talk | ULTRASOUND_NORMAL | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | talk | ULTRASOUND_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | talk | ULTRASOUND_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | talk | ULTRASOUND_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | talk | ULTRASOUND_FAST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | talk | ULTRASOUND_FAST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | talk | ULTRASOUND_FAST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | talk | ULTRASOUND_FAST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | talk | ULTRASOUND_FAST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | talk | ULTRASOUND_FAST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | talk | ULTRASOUND_FASTEST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 13.0 |
| 1m | talk | ULTRASOUND_FASTEST | off | random | 60 | 25 | 1 | 17 / 20 | 85.0% | 19.0 |
| 1m | talk | ULTRASOUND_FASTEST | off | random | 120 | 25 | 1 | 16 / 20 | 80.0% | 21.4 |
| 1m | talk | ULTRASOUND_FASTEST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 13.0 |
| 1m | talk | ULTRASOUND_FASTEST | on | random | 60 | 25 | 1 | 16 / 20 | 80.0% | 17.9 |
| 1m | talk | ULTRASOUND_FASTEST | on | random | 120 | 25 | 1 | 13 / 20 | 65.0% | 17.4 |
| 1m | weak devices | AUDIBLE_NORMAL | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | weak devices | AUDIBLE_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | weak devices | AUDIBLE_NORMAL | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | weak devices | AUDIBLE_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 1m | weak devices | AUDIBLE_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 1m | weak devices | AUDIBLE_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 1m | weak devices | AUDIBLE_FAST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | weak devices | AUDIBLE_FAST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | weak devices | AUDIBLE_FAST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | weak devices | AUDIBLE_FAST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 1m | weak devices | AUDIBLE_FAST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 1m | weak devices | AUDIBLE_FAST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 1m | weak devices | AUDIBLE_FASTEST | off | random | 20 | 25 | 1 | 13 / 20 | 65.0% | 8.5 |
| 1m | weak devices | AUDIBLE_FASTEST | off | random | 60 | 25 | 1 | 11 / 20 | 55.0% | 12.3 |
| 1m | weak devices | AUDIBLE_FASTEST | off | random | 120 | 25 | 1 | 7 / 20 | 35.0% | 9.4 |
| 1m | weak devices | AUDIBLE_FASTEST | on | random | 20 | 25 | 1 | 3 / 20 | 15.0% | 2.0 |
| 1m | weak devices | AUDIBLE_FASTEST | on | random | 60 | 25 | 1 | 3 / 20 | 15.0% | 3.3 |
| 1m | weak devices | AUDIBLE_FASTEST | on | random | 120 | 25 | 1 | 3 / 20 | 15.0% | 4.0 |
| 1m | weak devices | ULTRASOUND_NORMAL | off | random | 20 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_NORMAL | off | random | 60 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_NORMAL | off | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_NORMAL | on | random | 20 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_NORMAL | on | random | 60 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_NORMAL | on | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_FAST | off | random | 20 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_FAST | off | random | 60 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_FAST | off | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_FAST | on | random | 20 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_FAST | on | random | 60 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_FAST | on | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_FASTEST | off | random | 20 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_FASTEST | off | random | 60 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_FASTEST | off | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_FASTEST | on | random | 20 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_FASTEST | on | random | 60 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 1m | weak devices | ULTRASOUND_FASTEST | on | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 2m | quiet | AUDIBLE_NORMAL | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 2m | quiet | AUDIBLE_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 2m | quiet | AUDIBLE_NORMAL | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 2m | quiet | AUDIBLE_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 2m | quiet | AUDIBLE_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 2m | quiet | AUDIBLE_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 2m | quiet | AUDIBLE_FAST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 2m | quiet | AUDIBLE_FAST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 2m | quiet | AUDIBLE_FAST | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 2m | quiet | AUDIBLE_FAST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 2m | quiet | AUDIBLE_FAST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 2m | quiet | AUDIBLE_FAST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 2m | quiet | AUDIBLE_FASTEST | off | random | 20 | 25 | 1 | 9 / 20 | 45.0% | 5.9 |
| 2m | quiet | AUDIBLE_FASTEST | off | random | 60 | 25 | 1 | 5 / 20 | 25.0% | 5.6 |
| 2m | quiet | AUDIBLE_FASTEST | off | random | 120 | 25 | 1 | 4 / 20 | 20.0% | 5.4 |
| 2m | quiet | AUDIBLE_FASTEST | on | random | 20 | 25 | 1 | 12 / 20 | 60.0% | 7.8 |
| 2m | quiet | AUDIBLE_FASTEST | on | random | 60 | 25 | 1 | 5 / 20 | 25.0% | 5.6 |
| 2m | quiet | AUDIBLE_FASTEST | on | random | 120 | 25 | 1 | 2 / 20 | 10.0% | 2.7 |
| 2m | quiet | ULTRASOUND_NORMAL | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 2m | quiet | ULTRASOUND_NORMAL | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 2m | quiet | ULTRASOUND_NORMAL | off | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 2m | quiet | ULTRASOUND_NORMAL | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 6.8 |
| 2m | quiet | ULTRASOUND_NORMAL | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 9.4 |
| 2m | quiet | ULTRASOUND_NORMAL | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 10.2 |
| 2m | quiet | ULTRASOUND_FAST | off | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 2m | quiet | ULTRASOUND_FAST | off | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 2m | quiet | ULTRASOUND_FAST | off | random | 120 | 25 | 1 | 19 / 20 | 95.0% | 14.0 |
| 2m | quiet | ULTRASOUND_FAST | on | random | 20 | 25 | 1 | 20 / 20 | 100.0% | 8.9 |
| 2m | quiet | ULTRASOUND_FAST | on | random | 60 | 25 | 1 | 20 / 20 | 100.0% | 13.2 |
| 2m | quiet | ULTRASOUND_FAST | on | random | 120 | 25 | 1 | 20 / 20 | 100.0% | 14.8 |
| 2m | quiet | ULTRASOUND_FASTEST | off | random | 20 | 25 | 1 | 8 / 20 | 40.0% | 5.2 |
| 2m | quiet | ULTRASOUND_FASTEST | off | random | 60 | 25 | 1 | 4 / 20 | 20.0% | 4.5 |
| 2m | quiet | ULTRASOUND_FASTEST | off | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |
| 2m | quiet | ULTRASOUND_FASTEST | on | random | 20 | 25 | 1 | 12 / 20 | 60.0% | 7.8 |
| 2m | quiet | ULTRASOUND_FASTEST | on | random | 60 | 25 | 1 | 3 / 20 | 15.0% | 3.3 |
| 2m | quiet | ULTRASOUND_FASTEST | on | random | 120 | 25 | 1 | 0 / 20 | 0.0% | 0.0 |

#### Decision

Rule (SPEC §11): the best effective B/s among random-payload settings at 1 m in rooms labelled "quiet", with at least 95% success over at least 20 frames. Gate A passes if that reaches 8 B/s.

**Gate A (simulated room): passed.** AUDIBLE_FAST, 120 B, DSS on, volume 25: 100.0% success, 14.8 B/s effective. This is the simulated acoustic channel, not real air: Gate A over a real laptop and phone has not been run (no devices), so the real-air verdict is still open.

- Same setting at 0.5m, quiet: 100.0% (20 / 20).
- Same setting at 1m, 44.1 kHz phone: 100.0% (20 / 20).
- Same setting at 1m, dry room: 100.0% (20 / 20).
- Same setting at 1m, live room: 0.0% (0 / 20).
- Same setting at 1m, talk: 100.0% (20 / 20).
- Same setting at 1m, weak devices: 100.0% (20 / 20).
- Same setting at 2m, quiet: 100.0% (20 / 20).

Settings for `.env`:

```
CICADA_PROTOCOL=AUDIBLE_FAST
CICADA_DSS=on
CICADA_VOLUME=25
CICADA_FRAME_MAX=120
```

**Fallback for harder rooms:** AUDIBLE_NORMAL, 60 B, DSS off, volume 25, 9.4 B/s here and at least 95.0% in every other condition tried (the chosen setting's worst is 0.0%). Switching is a change to `CICADA_PROTOCOL`, `CICADA_DSS` and `CICADA_FRAME_MAX`.

#### Qualifying settings in every condition

Success of each setting that qualified, in every condition it was tried, fastest first. — means not tried.

| setting | B/s | 0.5m quiet | 1m 44.1 kHz phone | 1m dry room | 1m live room | 1m quiet | 1m talk | 1m weak devices | 2m quiet | worst |
|---|---|---|---|---|---|---|---|---|---|---|
| AUDIBLE_FAST, 120 B, DSS off | 14.8 | 100% | 100% | 100% | 0% | 100% | 95% | 100% | 100% | 0% |
| AUDIBLE_FAST, 120 B, DSS on (chosen) | 14.8 | 100% | 100% | 100% | 0% | 100% | 100% | 100% | 100% | 0% |
| ULTRASOUND_FAST, 120 B, DSS off | 14.8 | 100% | 100% | 100% | 80% | 100% | 100% | 0% | 95% | 0% |
| ULTRASOUND_FAST, 120 B, DSS on | 14.8 | 100% | 100% | 100% | 25% | 100% | 100% | 0% | 100% | 0% |
| AUDIBLE_FAST, 60 B, DSS on | 13.2 | 100% | 100% | 100% | 0% | 100% | 95% | 100% | 100% | 0% |
| ULTRASOUND_FAST, 60 B, DSS off | 13.2 | 100% | 100% | 100% | 85% | 100% | 100% | 0% | 100% | 0% |
| ULTRASOUND_FAST, 60 B, DSS on | 13.2 | 100% | 95% | 100% | 85% | 100% | 100% | 0% | 100% | 0% |
| AUDIBLE_FAST, 60 B, DSS off | 12.5 | 100% | 100% | 100% | 0% | 95% | 100% | 100% | 100% | 0% |
| ULTRASOUND_FASTEST, 20 B, DSS off | 12.4 | 100% | 95% | 100% | 0% | 95% | 100% | 0% | 40% | 0% |
| AUDIBLE_NORMAL, 120 B, DSS off | 10.2 | 100% | 100% | 100% | 90% | 100% | 95% | 100% | 100% | 90% |
| AUDIBLE_NORMAL, 120 B, DSS on | 10.2 | 100% | 100% | 100% | 100% | 100% | 90% | 100% | 100% | 90% |
| ULTRASOUND_NORMAL, 120 B, DSS off | 10.2 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 0% |
| ULTRASOUND_NORMAL, 120 B, DSS on | 10.2 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 0% |
| AUDIBLE_NORMAL, 60 B, DSS off (fallback) | 9.4 | 100% | 100% | 100% | 95% | 100% | 100% | 100% | 100% | 95% |
| AUDIBLE_NORMAL, 60 B, DSS on | 9.4 | 100% | 100% | 100% | 100% | 100% | 95% | 100% | 100% | 95% |
| ULTRASOUND_NORMAL, 60 B, DSS off | 9.4 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 0% |
| ULTRASOUND_NORMAL, 60 B, DSS on | 9.4 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 0% |
| AUDIBLE_FAST, 20 B, DSS off | 8.9 | 100% | 100% | 100% | 35% | 100% | 100% | 100% | 100% | 35% |
| ULTRASOUND_FAST, 20 B, DSS off | 8.9 | 100% | 100% | 100% | 70% | 100% | 100% | 0% | 100% | 0% |
| ULTRASOUND_FAST, 20 B, DSS on | 8.9 | 100% | 100% | 100% | 90% | 100% | 100% | 0% | 100% | 0% |
| AUDIBLE_FAST, 20 B, DSS on | 8.5 | 100% | 100% | 100% | 50% | 95% | 100% | 100% | 100% | 50% |
| AUDIBLE_NORMAL, 20 B, DSS on | 6.8 | 100% | 100% | 100% | 90% | 100% | 100% | 100% | 100% | 90% |
| ULTRASOUND_NORMAL, 20 B, DSS off | 6.8 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 0% |
| ULTRASOUND_NORMAL, 20 B, DSS on | 6.8 | 100% | 100% | 100% | 100% | 100% | 100% | 0% | 100% | 0% |
| AUDIBLE_NORMAL, 20 B, DSS off | 6.5 | 100% | 100% | 100% | 90% | 95% | 100% | 100% | 100% | 90% |
<!-- spike:report:sim:end -->

### Simulated conditions, best settings and margins

<!-- spike:report:sim-levels:start -->
Generated by `pnpm spike:sim` on 2026-12-12: 16 runs of 18 settings and a 396-run level sweep, 20 frames each, in 1031 s.

Average signal-to-noise ratio in each band's frequencies as captured, from the runs above:

| run | distance | room RT60 | background | devices | phone rate | clock mismatch | audible band SNR | ultrasound band SNR | settings at ≥95% |
|---|---|---|---|---|---|---|---|---|---|
| 1m-quiet | 1m | 0.5 s | quiet (35 dB SPL) | typical laptop and phone | 48 kHz | 40 ppm | 22.9 dB | 17.8 dB | 25 / 36 |
| 0.5m-quiet | 0.5m | 0.5 s | quiet (35 dB SPL) | typical laptop and phone | 48 kHz | 40 ppm | 26.1 dB | 21.5 dB | 36 / 36 |
| 2m-quiet | 2m | 0.5 s | quiet (35 dB SPL) | typical laptop and phone | 48 kHz | 40 ppm | 21.0 dB | 16.6 dB | 24 / 36 |
| 1m-talk | 1m | 0.5 s | talk (55 dB SPL) | typical laptop and phone | 48 kHz | 40 ppm | 13.2 dB | 20.0 dB | 25 / 36 |
| 1m-weak | 1m | 0.5 s | quiet (35 dB SPL) | weak laptop speaker and phone mic | 48 kHz | 100 ppm | 15.2 dB | -4.7 dB | 12 / 36 |
| 1m-44k | 1m | 0.5 s | quiet (35 dB SPL) | typical laptop and phone | 44.1 kHz | 40 ppm | 22.9 dB | 17.8 dB | 26 / 36 |
| 1m-dry | 1m | 0.3 s | quiet (35 dB SPL) | typical laptop and phone | 48 kHz | 40 ppm | 21.6 dB | 16.7 dB | 36 / 36 |
| 1m-live | 1m | 0.8 s | quiet (35 dB SPL) | typical laptop and phone | 48 kHz | 40 ppm | 24.4 dB | 19.1 dB | 9 / 36 |

Frames that passed the CRC with wrong bytes, across every run: 0.

Fastest setting at ≥95% in each run (effective B/s = bytes × success ÷ (airtime + 150 ms)):

| run | setting | success | effective B/s |
|---|---|---|---|
| 1m-quiet | AUDIBLE_FAST, 120 B, DSS off | 100% | 14.8 |
| 0.5m-quiet | AUDIBLE_FASTEST, 120 B, DSS off | 100% | 26.8 |
| 2m-quiet | AUDIBLE_FAST, 120 B, DSS off | 100% | 14.8 |
| 1m-talk | ULTRASOUND_FAST, 120 B, DSS off | 100% | 14.8 |
| 1m-weak | AUDIBLE_FAST, 120 B, DSS off | 100% | 14.8 |
| 1m-44k | AUDIBLE_FAST, 120 B, DSS off | 100% | 14.8 |
| 1m-dry | AUDIBLE_FASTEST, 120 B, DSS off | 100% | 26.8 |
| 1m-live | ULTRASOUND_NORMAL, 120 B, DSS off | 100% | 10.2 |

Signal level needed at 1 m (quiet room, typical devices), in dB SPL: the lowest level from which every level up to 54 dB decoded at least 95% of 20 frames. **Margin** is how far under the typical laptop's 48 dB SPL that is; the weak profile plays at 42 dB.

| protocol | DSS | 20 B needs | 60 B needs | 120 B needs | 20 B margin | 60 B margin | 120 B margin |
|---|---|---|---|---|---|---|---|
| AUDIBLE_NORMAL | off | 33 | 33 | 33 | 15 dB | 15 dB | 15 dB |
| AUDIBLE_NORMAL | on | 36 | 36 | 36 | 12 dB | 12 dB | 12 dB |
| AUDIBLE_FAST | off | 33 | 36 | 36 | 15 dB | 12 dB | 12 dB |
| AUDIBLE_FAST | on | 33 | 36 | 36 | 15 dB | 12 dB | 12 dB |
| AUDIBLE_FASTEST | off | > 54 | > 54 | > 54 | none | none | none |
| AUDIBLE_FASTEST | on | > 54 | > 54 | > 54 | none | none | none |
| ULTRASOUND_NORMAL | off | 36 | 39 | 39 | 12 dB | 9 dB | 9 dB |
| ULTRASOUND_NORMAL | on | 39 | 39 | 39 | 9 dB | 9 dB | 9 dB |
| ULTRASOUND_FAST | off | 36 | 39 | 36 | 12 dB | 9 dB | 12 dB |
| ULTRASOUND_FAST | on | 36 | 39 | 39 | 12 dB | 9 dB | 9 dB |
| ULTRASOUND_FASTEST | off | 39 | 54 | > 54 | 9 dB | -6 dB | none |
| ULTRASOUND_FASTEST | on | > 54 | > 54 | > 54 | none | none | none |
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
| Unit tests: spike 74 (frame format, CRC-8, statistics, WAV writer, ggwave in both bands at 48 and 44.1 kHz, the Gate A report), simulated channel 19 (DSP against reference results, room decay, harness), library 15, server 35 (tools, prompt, validation, model call over HTTP), benchmark scoring 9 | `pnpm test` | 152 passed |
| Simulated over-the-air procedure: 8 conditions × 36 settings × 20 frames, plus a 396-run level sweep | `pnpm spike:sim` | Gate A passed, simulated (§3b); 17 min on 4 cores |
| Chromium with a fake microphone: self-test of all 48 protocol × DSS × size rows, receive of a recorded sweep (plain and DSS), send, ultrasound band selector and send | `pnpm test:e2e` | 4 passed |
| Type check (strict) | `pnpm typecheck` | clean |
| Production build | `pnpm spike:build` | builds to `dist/audio-spike/`, with the AudioWorklet as a separate file |
| Unit and property tests, all packages (Dec 12, end of Phase 3): spike, simulator, library, server routes, protocol, link scenarios (17) and M7 property tests, the phone's return path and status bar | `pnpm test` | 311 passed |
| Gate B: console and phone in two Chromium tabs over the broadcast transport (§8) | `pnpm test:e2e` | 6 passed (with the 4 spike tests) |
| Unit and property tests, all packages (Dec 12, end of Phase 4): adds the audio transport (modem, busy detection, the transport over a perfect wire, a whole message through both link engines), the room medium, and the stalled-wait regression | `pnpm test` | 335 passed |
| Gate C, simulated: 9 conditions, 34 trials of the full first screen in a two-way room (§9) | `pnpm gate:c` | passed; about 4.5 min on 4 cores |
| The phone hears a recording of the first screen through Chromium's fake microphone and renders it | `pnpm test:e2e` | 7 passed (with the spike and Gate B tests) |
| Unit and property tests, all packages (Dec 12, end of Phase 5): adds `packages/bench` (C1 converter, byte measures against the report), dictionary build and freeze checks, phone persistence, the covered-microphone transport test and the room's separate hiss | `pnpm test` | 360 passed |
| Gate C, simulated, with a covered-microphone row: 10 conditions, 37 trials (§9) | `pnpm gate:c` | passed; covered statement lost and recovered in 3 of 3 |
| Both HUDs against `docs/bench-bytes.json` (M10), and a reload that keeps screen, form and session | `pnpm test:e2e` | 8 passed (with the spike, Gate B and phone-sound tests) |
| Byte report: demo screens and corpus, four measures (§10) | `pnpm bench` | writes `docs/bench-bytes.md` and `.json` |
| Unit and property tests, all packages (Dec 12, end of Phase 6): adds the phone's tool cache and 2 s debounce, result trimming, demo-data reset, both encodings and the fragment reset (A16), a room that loses one exact sound every time, and a NACK heard twice or arriving after the ACK | `pnpm test` | 379 passed |
| Gate D, simulated: the whole demo as sound, 8 trials at 1 m quiet and 3 with people talking (§11) | `pnpm gate:d` | passed, 8 of 8 (Dec 16, after A19); about 1 min on 4 cores |
| Gate C re-run with A16 (§9) | `pnpm gate:c` | passed; worst recovery times shorter |
| Integration tests 2 and 3, Gate D in the browser, and the phone app loading offline, with the spike, Gate B, reload and phone-sound tests | `pnpm test:e2e` | 11 passed (13 min) |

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

## 7. Link recovery (Phase 3, M7)

`pnpm bench:link --runs 200` runs the demo's three messages (first screen, clinics patch, children patch) through `SenderLink` and `ReceiverLink` on a simulated channel: AUDIBLE_FAST airtime computed from the waveform, 120 B frames, 20% reorder and 10% duplication on top of the loss rate, loss applied in both directions. Seeds 1–200, virtual time, about 4 s of wall time. Times run from send to the receiver's completion, in simulated seconds (median / 95th percentile).

| Loss | Fully recovered | first screen | clinics patch | children patch | Rendered twice | Errors |
|---|---|---|---|---|---|---|
| 0% | 100.0% (200/200) | 67.2 / 77.9 | 12.6 / 13.3 | 11.1 / 11.8 | 0 | 0 |
| 10% | 100.0% (200/200) | 85.4 / 115.0 | 12.6 / 31.1 | 11.1 / 29.9 | 0 | 0 |
| 30% | 99.5% (199/200) | 128.4 / 183.8 | 30.5 / 70.1 | 27.2 / 61.3 | 0 | 0 |
| 50% | 63.0% (126/200) | 193.3 / 259.5 | 55.2 / 121.0 | 51.7 / 109.3 | 0 | 0 |

Answered NACK rounds per message (600 messages per loss rate):

| Loss | 0 rounds | 1 | 2 | 3 | Completed with gaps |
|---|---|---|---|---|---|
| 0% | 584 | 16 | 0 | 0 | 0 |
| 10% | 315 | 259 | 25 | 1 | 0 |
| 30% | 123 | 244 | 209 | 24 | 1 |
| 50% | 65 | 195 | 202 | 136 | 89 |

- **M7 passes:** 99.5% full recovery at 30% loss against the 95% bar. The fast-check property tests (`packages/link/src/link.property.test.ts`) assert the same bars on random seeds: 100% at 0% and 10%, at least 95% at 30%; at 50% they only check that nothing renders twice or errors.
- Re-run Dec 16 under protocol v2 (6-byte header, HELLO repeats until confirmed, A19's padded END). The first screen got about 10 s slower than in v1 at 0% loss: one more header byte per frame and four more HELLOs before the phone confirms.
- The 16 rounds at 0% loss come from reordering alone: a statement delayed by up to 3 s can still be in flight when the receiver decides.
- "Rendered twice" counts statements the receiver applied more than once: always 0, at every loss rate, despite duplication.
- The first version counted every NACK as a round and resent each missing statement once. It recovered fully in only 23% of 30%-loss runs, because lost NACKs and lost resends used up the three rounds. The policy in [PROTOCOL.md](PROTOCOL.md#link-engines-and-recovery-a13) (A13) is what these tables measure.

### The first screen is over the 45 s target (A14)

The spec's reference first screen (`corpus/replay/first-screen.oui`, the program the replay server sends) is larger than the estimate in SPEC §1 and A1:

| | SPEC §1 estimate | Measured (Dec 16, protocol v2) |
|---|---|---|
| Statements | 9 | 14 |
| OpenUI, minified | – | 873 B |
| Codec A | 143 B | 516 B |
| On air: 14 statement frames (6-byte header and CRC included) | about 200 B | 614 B |
| On air with HELLO and END | – | 723 B (5 HELLOs: the laptop repeats it until the phone confirms, A17) |
| Time on AUDIBLE_FAST, no loss | about 22 s | 67.2 s median (bench); 64.6 s in the simulated room (Gate C) |

Part of the gap is fixed cost: 20 transmissions (5 HELLOs, 14 statements, END) × (0.94 s + 0.15 s gap) is about 22 s before any payload byte. The codec A ratio here (59%) is if anything optimistic, because this program is in the stand-in corpus the dictionary was built from. The clinics and children patches (12.6 s and 11.1 s on the same bench) are well inside any budget. The response follows the SPEC §19 risk table; the decision is in PHASES, Phase 5.

## 8. Apps in the browser (Phase 3, Gate B)

`apps/receiver/e2e/gate-b.spec.ts`, run by `pnpm test:e2e` against the replay server. The console and the phone are two tabs of one Chromium, on the broadcast transport, with the real AUDIBLE_FAST airtime (frames are posted after their air time).

| Test | What it checks | Result (Dec 12) |
|---|---|---|
| 30% loss both ways, first screen | the phone shows at least 3 partial screens before the whole one; its status bar shows "Waiting for N cards"; the console marks statements resent; the phone ends with exactly the console's mirror and no "could not be received"; no page errors | passed in each of the last 3 runs, 1.6–2.8 min |
| No loss, Register tap on the phone | `register_household` runs on the laptop over RPC; the callout appears; the ACTION brings back the clinics patch; `list_clinics` runs over RPC; the table renders under the form with the typed name kept | passed, 1.6 min |

The first test once missed the "Waiting for" status while sampling once a second; the page now records every status change itself.

## 9. Gate C, simulated (Phases 4 to 6)

`pnpm gate:c` sends the reference first screen (14 statements) from a simulated laptop to a simulated phone in one room. Both run the real link engines and `AudioTransport` on `SharedAir`, on the virtual clock. Each device hears the other through its speaker, the room's reverberation, the distance and its microphone, hears itself from 15 cm, and hears the room's noise; the two clocks run 40 ppm apart (100 ppm for the weak devices). The phone answers over the same air, so busy detection and turn-taking are part of every trial.

A statement frame counts as first-pass when the phone decodes it before the laptop sends it a second time. A trial counts as complete only when the phone's screen is exactly the first screen, in statement order. Gate C passes when every 1 m quiet trial is complete and the pooled first-pass rate is at least 90%. The report is `docs/bench-sim/gate-c.md` (and `.json`).

**Gate C (simulated): PASS.** At 1m-quiet, 10 of 10 trials delivered the full first screen exactly; 100.0% of statement frames passed first time (bar: 90.0%; worst trial 100.0%).

**Mic covered (Phase 5 exit, simulated):** in 3 of 3 trials the covered statement was lost, and 3 of those 3 recovered it exactly through NACK, in 74.9 s median.

| Condition | Room RT60 | Noise | Devices | Phone rate | Trials | First-pass frames | Worst trial | Complete | NACK rounds | Screen complete, median (max) | ACK heard, median | Phone false busy per trial |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1m-quiet (gate) | 0.5 s | quiet (35 dB SPL) | typical laptop and phone | 48 kHz | 10 | 100.0% | 100.0% | 10/10 | 0 | 64.6 s (64.8 s) | 68.1 s | 0.0 s |
| 0.5m-quiet | 0.5 s | quiet (35 dB SPL) | typical laptop and phone | 48 kHz | 3 | 100.0% | 100.0% | 3/3 | 0 | 64.7 s (64.8 s) | 68.2 s | 0.0 s |
| 2m-quiet | 0.5 s | quiet (35 dB SPL) | typical laptop and phone | 48 kHz | 3 | 100.0% | 100.0% | 3/3 | 0 | 64.7 s (64.8 s) | 68.1 s | 0.0 s |
| 1m-talk | 0.5 s | talk (55 dB SPL) | typical laptop and phone | 48 kHz | 3 | 100.0% | 100.0% | 3/3 | 0 | 64.4 s (64.4 s) | 67.8 s | 0.0 s |
| 1m-weak | 0.5 s | quiet (35 dB SPL) | weak laptop speaker and phone mic | 48 kHz | 3 | 100.0% | 100.0% | 3/3 | 0 | 64.4 s (64.4 s) | 67.8 s | 0.0 s |
| 1m-44k | 0.5 s | quiet (35 dB SPL) | typical laptop and phone | 44.1 kHz | 3 | 97.6% | 92.9% | 3/3 | 1 | 64.5 s (84.7 s) | 68.0 s | 0.0 s |
| 1m-dry | 0.3 s | quiet (35 dB SPL) | typical laptop and phone | 48 kHz | 3 | 100.0% | 100.0% | 3/3 | 0 | 64.4 s (64.5 s) | 67.9 s | 0.0 s |
| 1m-live | 0.8 s | quiet (35 dB SPL) | typical laptop and phone | 48 kHz | 3 | 14.3% | 7.1% | 0/3 | 0 | — s (— s) | — s | 0.0 s |
| 1m-live, ULTRASOUND_NORMAL | 0.8 s | quiet (35 dB SPL) | typical laptop and phone | 48 kHz | 3 | 97.6% | 92.9% | 3/3 | 1 | 87.2 s (99.7 s) | 91.7 s | 0.0 s |
| 1m-quiet, mic covered | 0.5 s | quiet (35 dB SPL) | typical laptop and phone | 48 kHz | 3 | 92.9% | 92.9% | 3/3 | 3 | 74.9 s (75.1 s) | 76.0 s | 0.0 s |

Reading the results:
- **Every condition except the live room completes,** at 0.5 m, 1 m and 2 m, with people talking, with weak devices and with a phone at 44.1 kHz. A single lost frame costs one NACK round, about 10 s. Before A16 (Phase 6), the resend repeated the lost frame's bytes and often failed the same way, so a lost frame could cost up to a minute with people talking or a weak speaker; re-run with A16, the slowest of these trials took 67 s instead of 119 s.
- **The live room (RT60 0.8 s) fails on AUDIBLE_FAST:** the phone never decodes HELLO, so it never has a session. Numbering HELLO's copies (A16) does not change this: the phone decodes 1 to 3 of 14 statements, so the reverberation smears this protocol whatever its bytes. ULTRASOUND_NORMAL completes all three trials there. This is the fallback in Phase 4's Owner decision.
- **No false busy on the phone.** Its microphone never reported busy while neither device was playing, so its replies never waited on a phantom.
- **Mic covered (Phase 5's exit).** In the last row, the phone's microphone is covered for one statement, the laptop's 5th transmission: a finger takes about 40 dB off the room's sound, but not the microphone's own hiss. Every trial lost that statement and recovered it through one NACK round, about 10 s later than an uncovered run. The first version of the cover scaled the hiss too; since ggwave does not care about level, nothing was lost.
- **This is a model, not the air.** The room, the devices and the noise are calibrated estimates (§3b). The run on real devices (`docs/GATE_C.md`) is still needed, and its result replaces this one.

## 10. Bytes: OpenUI against JSON (Phase 5, M10)

`pnpm bench` measures every demo screen and corpus program four ways with `packages/bench`, the code both HUDs run (A15). The report is `docs/bench-bytes.md` (and `.json`):

Generated by `pnpm bench` on 2026-12-16. Corpus: spec, no held-out set: these programs also trained both dictionaries, so the compressed numbers are flattered. Protocol dictionary e05b4706, C1 dictionary e3b0c442.

OpenUI raw and codec A count only the statements the message carries. JSON is always the whole screen after the message, because C1 JSON has no patch form. JSON deflated is the C1 JSON compressed in one piece with the C1 dictionary; the last column, for reference, uses no dictionary, so it does not depend on the corpus.

| Screen | Set | Mode | Statements | OpenUI raw | OpenUI codec A | JSON raw | JSON deflated | codec A / JSON deflated | JSON deflated, no dictionary |
|---|---|---|---|---|---|---|---|---|---|
| first-screen | demo | full | 14 | 873 B | 516 B | 3190 B | 735 B | 70% | 735 B |
| clinics-patch | demo | patch | 3 | 140 B | 77 B | 3588 B | 808 B | 10% | 808 B |
| children-patch | demo | patch | 3 | 118 B | 53 B | 3787 B | 834 B | 6% | 834 B |
| spec-first-screen | training | full | 14 | 873 B | 516 B | 3190 B | 735 B | 70% | 735 B |
| spec-clinics-patch | training | patch | 3 | 140 B | 77 B | 3588 B | 808 B | 10% | 808 B |
| spec-children-patch | training | patch | 3 | 118 B | 53 B | 3389 B | 763 B | 7% | 763 B |

Full screens in the corpus set: codec A 516 B against JSON deflated 735 B (70%); OpenUI raw 873 B against JSON raw 3190 B (27%).

Reading the results:
- **Raw, OpenUI is about a quarter of the JSON:** 873 B against 3,190 B for the first screen. This comparison does not depend on the corpus.
- **Compressed, codec A is 70% of the deflated JSON** on the first screen (516 B against 735 B), even though the JSON is compressed in one piece and codec A one statement at a time. For a patch the gap is far wider (77 B against 808 B), because C1 JSON has to resend the whole screen.
- **The stand-in corpus cannot settle the compressed comparison.** It has one full screen, so the C1 dictionary is empty and the JSON gets plain deflate, while codec A's dictionary was trained on these same programs. Both effects are small next to the gap, but the claim waits for the real corpus with held-out programs (M5), when `pnpm corpus:gen`, `pnpm dict:build` and `pnpm bench` run again.
- **An earlier build flattered JSON.** Training the C1 dictionary on every program's screen, patches included, put the first screen into the dictionary three times, and the "deflated" first screen came out at 327 B. The C1 dictionary now uses full screens only (A15).
- **M10:** the Gate B browser test reads both HUDs after the first screen and after the clinics patch, and checks them against this report: equal on both screens.


## 11. Gate D, simulated (Phase 6)

`pnpm gate:d` runs the whole of `docs/DEMO.md` in the simulated room of §9, as sound, with the real link engines, the phone's tool provider and the server's tools behind the call-key cache. The steps: the first screen; Register (`register_household` on the return path); the clinic tap (ACTION); the clinics patch, then its `list_clinics` query; and the children-under-five patch, with the phone's microphone covered for every transmission of `fCh`'s first pass. A trial passes when every step finishes, the phone's screen is exactly the three messages merged in the order they were sent, the server recorded exactly one household, and `fCh` was lost under the cover and came back through NACK. Gate D passes when every 1 m quiet trial passes. The report is `docs/bench-sim/gate-d.md` (and `.json`).

**Gate D (simulated): PASS.** At 1m-quiet, 8 of 8 trials ran the whole demo: the phone's screen was exactly the three messages merged, the server recorded exactly one household, and fCh was lost under the covered microphone and came back through NACK.

| Condition | Noise | Trials | Pass | Demo on air, median (max) | Households | Tool runs | NACK rounds, median | Laptop bytes, median | Phone bytes, median |
|---|---|---|---|---|---|---|---|---|---|
| 1m-quiet (gate) | quiet (35 dB SPL) | 8 | 8/8 | 126.0 s (201.1 s) | 1 | 2 | 1.0 | 1055.0 | 117.0 |
| 1m-talk | talk (55 dB SPL) | 3 | 3/3 | 137.4 s (154.0 s) | 1 | 2 | 1.0 | 1069.0 | 117.0 |

Each step's time on the air, median (max) in seconds:

| Step | 1m-quiet | 1m-talk |
|---|---|---|
| First screen | 68.0 (82.8) | 68.1 (68.2) |
| Register → household number | 6.0 (6.1) | 6.0 (6.4) |
| Clinic tap heard | 5.4 (5.5) | 5.4 (5.5) |
| Clinics patch | 16.6 (34.0) | 16.4 (16.7) |
| list_clinics rows | 5.5 (14.1) | 5.5 (5.5) |
| Children patch (fCh covered) | 24.6 (58.6) | 35.5 (52.3) |

Trials that did not pass:

- none

Reading the results:
- **The demo takes about 2 minutes on the air,** more than half of it the first screen. Register answers in about 6 s, and the clinic tap reaches the laptop in about 5 s. A lost tool call or answer costs one retry, 5 s later: the register and query maxima of about 20 s and 14 s are those retries.
- **The covered microphone always loses `fCh`, and one NACK round brings it back.** With people talking, the NACK round takes longer (41 s for the patch instead of 24 s), because the phone waits for quiet before it answers.
- **One household in every trial,** although the phone retried tool calls: the server's call-key cache answered the retries without running the tool again.
- **Identical copies fail identically (A16).** Before A16, 4 of 8 trials stopped: a tool call or its answer, sent again byte for byte, failed every time, in a room where the frames around it got through. After the encoding switch, one trial in eight still stopped: the phone missed all 16 copies of one END frame. With a copy number in END's `seq`, the second copy got through. After the audit (Dec 16, protocol v2) one trial in eight stopped the same way again: the phone missed all 20 copies of the first screen's END although each had its own copy number, so it never learned the count. Since A19, END's repeats alternate a padded 8-byte form, which moves every tone, and a NACK made without END asks for the gaps it already knows; that trial now completes, and the re-run passes 8 of 8. In a fixed room, a frame's sound meets the same echoes and dead spots every time, so repeating it changes nothing; changing its bytes does. Real rooms have standing waves too, so this is expected over the air as well.
- **Register with frames lost and duplicated (integration 3) found a sender bug.** When the laptop heard a NACK twice, it ran a whole extra resend round, and it kept running resend rounds already queued after the phone's ACK. Meanwhile the phone's tool call waited for a quiet channel, and its 45 s timeout ran out. Measured on the link alone (the phone loses 30% of what it hears, the laptop hears half of all frames twice, Register right after the first screen is ACKed, 100 seeds): 93 of 100 calls succeeded before A16 and 88 of 100 with it, median 15–17 s. With the fix (a NACK copy heard twice is answered once, since A16's copy number tells a repeat from an echo, and an ACK cancels the message's resends), 100 of 100, median 4.0 s. The browser test had passed once before by luck.
- **This is a model, not the air.** The run on real devices (`docs/DEMO.md`) is still needed.

## 12. Demo soak (Phase 7)

`pnpm test:soak` (`apps/receiver/e2e/soak.spec.ts`) runs the demo script of `docs/DEMO.md` five times in a row, in one console tab and one phone tab that stay open throughout, with the replay server. Between runs only the console's **Reset** is pressed, as between takes on the day. Each run is the Gate D browser test: the first screen, the typed form, Register, the clinics patch, and the children patch with `fCh` lost once. Each must end with every statement acknowledged, the HUDs equal to `pnpm bench`, exactly one household on the server, and no page error.

**Phase 7 exit (browser): PASS** on Dec 13: 5 of 5 runs, 117 s each, 9.9 min in all, no page errors.

| Run | Time | JS heap after the run |
|---|---|---|
| 1 | 117 s | 39.6 MB |
| 2 | 117 s | 39.6 MB |
| 3 | 117 s | 39.6 MB |
| 4 | 117 s | 39.6 MB |
| 5 | 117 s | 39.6 MB |

- The heap figure is Chrome's `performance.memory`. Both tabs report the same number, because they share one renderer process, and it does not grow from run to run.
- Same caveat as §8: the frames travel between tabs with their real airtime, not as sound. The air is covered by the simulated Gates C and D (§9, §11) and, once devices exist, by §13.

## 13. Physical test matrix (SPEC §16)

To be filled in on the real devices, after Gate A has fixed the settings in `.env`. Each row is the first screen sent from the console with **sound** as the transport, three times in a row; take the numbers from the console's HUD ("This message on air", "Effective rate") and the phone's status line. Success % is the share of statement frames the phone heard the first time: the console's frame log shows which statements were resent.

Not run yet: no devices were available to the build (PHASES, Phase 7 Owner). The simulated room's version of each row is in §9.

| Distance | Room | Volume | Success % (first pass) | Effective B/s | Full-screen time | Notes | Status |
|---|---|---|---|---|---|---|---|
| 0.5 m | quiet | 25 | | | | | not run |
| 1 m | quiet | 25 | | | | | not run |
| 2 m | quiet | 35 | | | | | not run |
| 1 m | background talk | 35 | | | | | not run |
| 1 m | phone screen locked | 25 | | | | The phone's Details sheet must say "Screen: kept on", and the screen must still arrive | not run |

Also record, once per device pair: the laptop and phone models, the browser versions, the phone's capture rate (Details sheet, "Microphone"), and its "Voice processing" line, which must read "off".
