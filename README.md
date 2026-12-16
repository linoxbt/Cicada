# Cicada

**AI interfaces that travel over sound to phones with no internet, built on OpenUI Lang.**

**Live:** [cicada-pi.vercel.app](https://cicada-pi.vercel.app) (laptop console) and [/phone/](https://cicada-pi.vercel.app/phone/) (phone app).

A model on an online laptop writes an interface. The laptop plays it through its speaker, one statement per chirp. A phone in airplane mode hears it and builds the screen while it arrives, and works even when some chirps are lost. Taps and tool calls go back to the laptop the same way.

| Laptop console | Phone, in airplane mode |
|---|---|
| ![The sender console: the prompt, the mirror of what the phone gets, statement chips and the byte HUD](docs/img/console.png) | ![The phone: the household form, received over sound](docs/img/phone.png) |

*Both screens from the browser test, after the first screen arrived. Over sound it takes about 65 s; see [Limits](#limits-and-roadmap).*

## Who it's for

**One device with internet, many phones without it.** Cicada turns a single connected laptop into an AI front desk for the phones beside it. The phones need no data, no Wi-Fi to join, no pairing and no setup at the moment of use. They only need the Cicada web app, installed once while they were online.

- **Disaster response.** A flood or storm takes down the cell towers. The relief post has one satellite or wired link. Volunteers' phones still need to register households, check stock and find open clinics. The model writes those screens on the spot, in the volunteers' words, and the post plays them to every phone in the room.
- **Clinics and aid points without data.** Hundreds of millions of people have a smartphone but can't afford a data bundle. A clinic or NGO desk with one connected laptop can hand a form, a checklist or a lookup table to the phone in the patient's hand, and get the answers back the same way.
- **Places where radios are off limits.** Some hospital wards, secure sites and exam halls ban or lock down Wi-Fi and Bluetooth. A speaker and a microphone are allowed almost everywhere.
- **One to many.** A speaker reaches every phone in the room at once, and nobody joins a network. Each phone picks its own address, so the laptop sends one screen to all of them, and answers each phone's taps on that phone alone. Every extra phone adds a few seconds of replies over sound.

**The bigger idea: AI interfaces in a few hundred bytes.** Sound is the link you can hear in a demo. The real work is making an interface small enough for the worst links there are. The first screen is 516 B. A follow-up change is 53 B, where JSON would resend 834 B ([Bytes](#bytes)). Payloads that small also fit SMS (140 B per message), LoRa radio and satellite texting, and the link code already runs on any transport ([Limits and roadmap](#limits-and-roadmap)).

A chat answer already fits through those links. An interface usually doesn't: a form, a table and a button arrive as kilobytes of JSON or HTML, all or nothing. Cicada sends an interface as small, independent statements that are useful the moment each one arrives, so the phone builds the screen while it is still arriving and keeps working offline.

## Sound, Wi-Fi or Bluetooth

**If every phone can join a Wi-Fi network, use Wi-Fi.** A laptop hotspot is thousands of times faster than sound. So Cicada does all three: the same frames go over sound, over Wi-Fi to a hub on the laptop, or over Bluetooth LE to the laptop. Sound is for the cases where the other two aren't possible, or aren't practical with a room full of phones you don't control.

| | Sound (Cicada) | Laptop Wi-Fi hotspot | Bluetooth |
|---|---|---|---|
| Speed | About 9 B/s | Megabytes per second | Kilobytes per second and up |
| Setup on each phone | None: open the app and tap Listen | Find the network, type the password, accept "no internet" | Pair, or pick the device in a chooser |
| Phones at once | Everyone in earshot; each extra phone adds about 2.5 s per reply round | Up to the hotspot's client limit (often about 10); the hub takes 64 | Depends on the laptop's Bluetooth stack |
| Works from a web page | Yes: speaker and mic APIs in the browser | Yes, once joined: open the laptop's address | From Chrome on Android (Web Bluetooth); not iOS Safari. The laptop must be the peripheral |
| Works from the installed app in airplane mode | Yes | No: the phone opens the laptop's own address instead (Wi-Fi back on, no internet needed) | Yes, with Bluetooth turned back on |
| Allowed where radios are banned | Yes | No | No |
| Needs | A speaker and a microphone | A laptop that can host a hotspot | Bluetooth on both ends |
| Range | About 1–2 m | Tens of metres | About 10 m |
| Can travel through other audio links | Yes, in principle: a PA system, a radio broadcast or a recording (untested) | No | No |

So sound trades speed for reach: zero setup, no radio, and nothing to install beyond a web page. That matters most when the phones belong to strangers, when there's no time to get everyone onto a network, or when radio use isn't allowed. Where a radio is fine, the same small statements take milliseconds: in the browser test, two phones on Wi-Fi had the first screen within seconds of **Send**, against about a minute over sound.

**How the two radio links work.** The laptop's server runs a hub at `/api/link`. Choose **nearby (Wi-Fi + Bluetooth)** in the console's Transport menu, and it shows a QR code. Phones on the laptop's network or hotspot scan it, which opens `https://<laptop>:5173/phone/?transport=wifi`. For Bluetooth, start the server with `CICADA_BLE=1` (after `pnpm --filter @cicada/server add @stoprocent/bleno`, a native module), and phones tap **Use Bluetooth instead** and pick "Cicada". Both kinds of phone join the same room. The hosted site on Vercel has no hub, so these two need the laptop to run `pnpm dev`. [docs/PROTOCOL.md](docs/PROTOCOL.md#nearby-links-wi-fi-and-bluetooth-a18) has the details.

## How it works

```
 LAPTOP (online)                                       PHONE (airplane mode)
 Agent server ──SSE──▶ Sender console                  Receiver app
 (model, tools)  ◀─HTTP─ splitter, validator,          decoder, reassembly,
                         codec, frame queue    ))) (((  OpenUI Renderer,
                         ──── STMT / END frames ────▶   tool calls
                         ◀── ACK / NACK / ACTION / RPC ──
```

1. The agent server streams the model's OpenUI Lang program to the sender console in the laptop browser.
2. The console splits it into statements as each line completes, validates each one against the component library, and asks the model to fix any that fail.
3. Each valid statement is compressed with a dictionary, framed with a CRC, and played through the speaker with [ggwave](https://github.com/ggerganov/ggwave).
4. The phone decodes the frames, renders whatever has arrived, and after the last frame asks again for exactly the statements it is missing.
5. A tap on the phone becomes an ACTION frame, and a `Query` or `Mutation` becomes an RPC frame. The laptop runs the tool, and the model's follow-up arrives as a patch.

## Why OpenUI Lang

OpenUI Lang programs are lists of independent assignments: `hdr = CardHeader("Register household")`. Four of its parsing rules make it fit a lossy link with only light framing on top:

- **Each statement stands alone**, so each one is a natural packet.
- **Forward references are legal.** `root` can name `frm` before `frm` exists, so statements can arrive in any order.
- **A missing or invalid statement is dropped, not fatal.** The renderer draws what it has and fills the gap when the statement arrives.
- **State lives on the client.** Typing into a form costs zero bytes on the air.

The honest version: other formats could do this with a custom protocol on top. OpenUI Lang gets it from its own parsing rules, so the phone runs the stock OpenUI `Renderer` with no changes.

## Bytes

The demo's screens, measured by `pnpm bench` with the same code both HUDs run ([docs/BENCHMARKS.md §10](docs/BENCHMARKS.md#10-bytes-openui-against-json-phase-5-m10)):

| Screen | Statements | OpenUI raw | OpenUI codec A | JSON raw | JSON deflated |
|---|---|---|---|---|---|
| First screen (the form) | 14 | 873 B | 516 B | 3,190 B | 735 B |
| Clinics patch | 3 | 140 B | 77 B | 3,588 B | 808 B |
| Children-under-five patch | 3 | 118 B | 53 B | 3,787 B | 834 B |

JSON is the same screen in Thesys C1 JSON. JSON has no patch form, so a follow-up resends the whole screen. That is why a patch costs 6–10% of the JSON.

**This is not yet the held-out table.** The compression dictionary was built from these same programs, because the real corpus from the model is still blocked on Nebius credits ([PHASES, Phase 1](docs/PHASES.md)). The raw columns don't depend on the dictionary. The compressed ones will be re-measured on held-out programs once the corpus is generated.

## Run it

Requirements: Node 22 or later, pnpm 10 (`corepack enable`), Chrome on the laptop, and an Android phone with Chrome on the same Wi-Fi.

```sh
pnpm install
cp .env.example .env     # NEBIUS_API_KEY and NEBIUS_MODEL; or skip both and use replay mode
pnpm dev                 # agent server, console (https://localhost:5173) and phone app (/phone/)
pnpm dev:replay          # the same, with the recorded demo instead of the model
```

1. **Once, while the phone is online, install the phone app.** Chrome installs a web app only from an origin it trusts, and the laptop's certificate is self-signed. So serve the app with `CICADA_HTTP=1 pnpm receiver:preview`, and open it either over USB (`adb reverse tcp:4174 tcp:4174`, then `http://localhost:4174/phone/`) or over Wi-Fi with one Chrome flag. Then add it to the home screen. [DEMO.md](docs/DEMO.md#once-while-the-phone-is-online-install-the-phone-app) has both routes step by step.
2. Switch the phone to airplane mode and open Cicada from the home screen. It loads offline with the **Offline** badge. Tap **Start listening**.
3. On the laptop, open `https://localhost:5173`, choose **sound (speaker, mic)** in the Transport menu, type a prompt and press **Send**.

[docs/DEMO.md](docs/DEMO.md) is the full demo script, with the setup checklist and what to do when a step fails. The four `CICADA_*` values in `.env` (protocol, DSS, volume, frame size) set the sound for both apps.

### Hosted on Vercel

The same three apps also run as one Vercel project, on one HTTPS origin: the console at `/`, the phone app at `/phone/`, and the agent server as a streaming function at `/api`. `pnpm vercel:build` writes the Vercel Build Output (`scripts/vercel-build.mjs`), and Vercel runs that same command when it builds from Git.

- Set `NEBIUS_API_KEY` in the Vercel project's environment variables (Settings → Environment Variables, type Sensitive). Until it is set, the hosted server answers every turn from the recordings and the console says replay mode.
- `NEBIUS_MODEL`, `NEBIUS_BASE_URL` and `REPLAY_FALLBACK` are set on the project; the `CICADA_*` audio values use the defaults unless set there too (they are baked into the phone build).
- The server keeps sessions in memory, as on the laptop. A cold start between two turns starts a fresh session, the same as pressing **Reset**.

Without devices, everything also runs in the browser and in a simulated room:

```sh
pnpm typecheck && pnpm test   # unit and property tests
pnpm test:e2e                 # Chromium: console and phone in two tabs, a fake microphone, the offline app
pnpm test:soak                # the demo five times in a row with no restart (about 25 min)
pnpm gate:c                   # the first screen as sound through a simulated room (about 4 min)
pnpm gate:d                   # the whole demo as sound through a simulated room (about 1.5 min)
pnpm bench                    # the byte table above
pnpm bench:link --runs 200    # recovery at 0–50% loss
```

## Protocol

Every frame is a 6-byte header, a payload, and a CRC-8, at most 120 bytes in all. One header byte addresses a phone, or every phone. `STMT` frames carry one statement each, compressed with codec A (raw DEFLATE with a preset dictionary). After `END`, the phone answers `ACK`, or `NACK` with a bitmap of missing statements, and the laptop resends only those. The phone answers on the same speaker-and-microphone link, taking turns by listening for silence first. No resend repeats the bytes of an earlier copy, because identical copies fail identically in the same room. A session starts with `HELLO`, which also checks that both ends run the same library and dictionary. With several phones, each answers in a random reply slot, and the laptop resends what any of them missed.

The full layout, every frame type, the codec, sessions, timing and two byte-level examples are in [docs/PROTOCOL.md](docs/PROTOCOL.md).

## Measured so far

| Check | Result | Where |
|---|---|---|
| Recovery at 30% loss in both directions (M7) | 99.5% of 200 runs fully recovered; nothing rendered twice | [BENCHMARKS §7](docs/BENCHMARKS.md#7-link-recovery-phase-3-m7) |
| First screen as sound at 1 m, simulated room (Gate C) | 10 of 10 trials complete; 100% of frames heard the first time (re-run Dec 16) | [BENCHMARKS §9](docs/BENCHMARKS.md#9-gate-c-simulated-phases-4-to-6) |
| Whole demo as sound, mic covered for one card, simulated room (Gate D) | 8 of 8 at 1 m quiet, 3 of 3 with people talking | [BENCHMARKS §11](docs/BENCHMARKS.md#11-gate-d-simulated-phase-6) |
| Five demo runs in a row, no restart (Phase 7 exit) | see BENCHMARKS §12 | [BENCHMARKS §12](docs/BENCHMARKS.md#12-demo-soak-phase-7) |
| Over the air on real devices (Gates A, C, D) | not run yet: needs a laptop and an Android phone | [BENCHMARKS §13](docs/BENCHMARKS.md#13-physical-test-matrix-spec-16) |

The simulated room models a speaker, the room's echo and noise, a phone microphone and clock drift. It is calibrated, but it is not the air, and the device runs replace its results.

## Limits and roadmap

- **Speed.** Sound carries about 11 bytes per second here. The first screen (14 statements, 723 B on air with the start signals) takes about 65 s in the simulated room. A follow-up patch takes 11–17 s. The spec's target for the first screen was 45 s. Shorter screens from the model are the planned fix.
- **Echoey rooms.** In a simulated room with a long echo (RT60 0.8 s), the default audible protocol fails and ultrasound works, at about 87 s for the first screen. It's a one-line change in `.env`.
- **iOS is untested.** Android Chrome is the target.
- **No encryption yet.** Anyone in the room can hear the frames. CRC-8 catches noise, not tampering.
- **Many phones cost time over sound.** Each phone answers in its own reply slot. On a simulated channel at 30% loss, the first screen reached 1 phone in 103 s on average, 2 phones in 151 s and 3 in 201 s (19–20 of 20 runs each; `pnpm bench:phones`).
- **Bluetooth is untested on a real radio.** The bridge and the phone's transport are tested against a fake radio. How many Bluetooth phones one laptop takes at once depends on its Bluetooth stack.
- **Next transports:** SMS and LoRa. The link engines run on any `Transport`; sound, Wi-Fi and Bluetooth are three implementations.

## Spec deviations

The build follows the installed packages over the build spec wherever they disagree (spec rule 2, §20). Every change is recorded in [docs/SPEC.md](docs/SPEC.md) as amendments A1–A18, and the protocol-level ones in [PROTOCOL.md, "Differences from the spec text"](docs/PROTOCOL.md#differences-from-the-spec-text). The ones a reader of the original spec would notice:

- **Prompt and tools (A3, A4, A9).** `generateSystemPrompt` takes tools and examples in different places than the spec wrote. There are four tools, not three. Example 1's `"tel"` input type doesn't exist and became `"text"`, and example 2's patch keeps the form.
- **ggwave (A9, A11).** ggwave returns signed bytes and doesn't enforce its 140-byte limit. Phones capturing at 44.1 kHz need a rate-scaled chunk size. Both ends must agree on DSS, or almost every frame decodes into scrambled bytes.
- **Frame size and settings (A12).** `FRAME_MAX` is 120 by default and lives in `.env` with the protocol, DSS and volume.
- **Sessions and recovery (A5, A13, A16).** HELLO and message numbering are defined. A NACK round counts only once it is answered, so lost NACKs don't use up the three rounds. No resend repeats an earlier copy's bytes.
- **First-screen size (A14).** The spec's reference first screen is 14 statements and 516 B compressed, not the 9 statements and 143 B it estimated, so it takes about 65 s instead of 22 s.
- **Many phones, Wi-Fi and Bluetooth (A18).** Protocol v2 adds a phone address to every frame; the spec had one phone and sound only.
- **Demo script (A10).** The covered-microphone moment uses the three-statement children-under-five follow-up, so part of the patch can visibly land first.
- **JSON baseline (A15).** The C1 JSON is minified, a patch is compared against the whole screen, and the C1 dictionary is trained on full screens only.

## Credits

- [OpenUI](https://github.com/thesysdev/openui) by Thesys: OpenUI Lang, the parser and the `Renderer`.
- [ggwave](https://github.com/ggerganov/ggwave) by Georgi Gerganov (MIT): data over sound.
- Nebius Token Factory: the model.
- [pako](https://github.com/nodeca/pako) (MIT and Zlib): DEFLATE with a preset dictionary.
- [Inter](https://rsms.me/inter/) and [Geist Mono](https://vercel.com/font) (both SIL OFL 1.1), bundled with Fontsource so the phone has them offline.
- Look: taken as a direction from the free "infra isoline" Framer template by Oleksandr Demydov (dark navy, one cyan signal colour, mono labels, contour lines). Nothing of it is copied; the contours are drawn live from the sound level (`packages/look`).

Built for Burn The Chat (Wildcard track). The build spec is [docs/SPEC.md](docs/SPEC.md) and the build plan is [docs/PHASES.md](docs/PHASES.md).

License: [MIT](LICENSE).
