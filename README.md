# Cicada

AI interfaces that travel over sound to phones with no internet, built on OpenUI Lang.

- Build spec: [docs/SPEC.md](docs/SPEC.md)
- Build phases: [docs/PHASES.md](docs/PHASES.md)
- Measured numbers: [docs/BENCHMARKS.md](docs/BENCHMARKS.md)

## Requirements

Node 22 or later and pnpm 10 (`corepack enable`).

## Audio spike (Phase 0)

```sh
pnpm install
pnpm spike          # HTTPS on the LAN: open https://<laptop-ip>:5173/audio-spike.html on laptop and phone
pnpm spike:bench    # ggwave reliability with no air, as a markdown table
pnpm spike:report   # Gate A verdict and .env settings from the CSVs in docs/bench/
pnpm spike:sim      # the same procedure through a simulated room, speaker and phone mic (about 20 min)
pnpm spike:build    # static build in dist/audio-spike/
```

The over-the-air procedure is in [docs/BENCHMARKS.md](docs/BENCHMARKS.md#3-over-the-air-gate-a). Tested on Android Chrome first; iOS Safari is untested.

## Library, prompt and model (Phase 1)

```sh
pnpm gen                                         # regenerate the system prompt and spec after a library change
pnpm bench:models --list                         # needs NEBIUS_API_KEY in .env
pnpm bench:models --models a,b,c --runs 3        # screening; then --runs 10 on the winner (M2)
```

## Protocol and codec (Phase 2)

`packages/protocol` is the wire protocol: frames, fragmentation, the statement splitter, codec A and the session rules. See [docs/PROTOCOL.md](docs/PROTOCOL.md).

```sh
pnpm corpus:gen --model <id>   # 30 corpus programs from Nebius (or --from-spec for the stand-in)
pnpm corpus:json               # return-path JSON samples from those programs
pnpm dict:build                # codec A and JSON-baseline dictionaries; --check verifies the committed ones
pnpm dict:freeze               # Dec 16: freeze the dictionary under its dictId (a later change needs a new dictId)
pnpm bench                     # bytes per screen: OpenUI raw and codec A against Thesys C1 JSON, raw and deflated
```

## The apps over simulated air (Phase 3)

Three processes: the agent server, the phone and the console. The console's dev server also serves the phone at `/phone/`, so both tabs share one origin (the broadcast transport needs that).

```sh
pnpm server:replay   # or `pnpm server` with NEBIUS_API_KEY and NEBIUS_MODEL in .env
pnpm receiver        # the phone, https://localhost:5174/phone/
pnpm sender          # the console, https://localhost:5173
```

Open `https://localhost:5173`. With **loopback** the phone runs inside the console page. With **broadcast**, open `https://localhost:5173/phone/` in a second tab; add `?loss=0.3` to drop 30% of what the phone hears. The console's sliders impair what the laptop hears. The certificates are self-signed; set `CICADA_HTTP=1` for plain HTTP on this machine. `?devtools=1` brings back OpenUI's Inspect widget.

```sh
pnpm bench:link --runs 200   # recovery and timing over simulated loss (seeded, about 4 s)
```

## Over sound (Phase 4)

The same three processes. The phone page now listens through the microphone by default; `?transport=broadcast` brings back the two-tab mode.

1. On the laptop, open `https://localhost:5173` and choose **sound (speaker and microphone)** in the Transport menu.
2. On an Android phone running Chrome, on the same Wi-Fi, open `https://<laptop-ip>:5173/phone/` and tap **Start listening**. Once the page has loaded, the phone can go into airplane mode.
3. Press **Send** on the laptop.

The four `CICADA_*` lines of `.env` (protocol, DSS, volume, frame size) set the sound for both apps. The server checks them at start. The phone builds them in, so restart `pnpm receiver` and reload the phone after changing them. A phone URL can override them for one session (`?protocol=AUDIBLE_NORMAL&dss=off&volume=40&frameMax=60`). Chrome on Android is the target. iOS Safari is untested.

`docs/GATE_C.md` is the over-the-air checklist on real devices. Without devices, the same test runs in a simulated room:

```sh
pnpm gate:c          # Gate C in the simulated room: first screen at 1 m, plus other conditions (about 4 min)
```

## The whole demo, offline (Phase 6)

`docs/DEMO.md` is the demo script and its rehearsal steps: installing the phone app while online, the script itself, and what to do when a step fails. The phone runs as an installed app, so it opens in airplane mode with its screen, typed values and session:

```sh
CICADA_HTTP=1 pnpm receiver:preview   # the phone app's production build, with its service worker, on port 4174
```

The phone sends taps and tool calls back over sound: Register runs `register_household` on the laptop and the household number comes back; read-only queries are cached on the phone and re-runs wait 2 s. The console's **Reset** restarts the demo data, and **Lose statement** drops one card on purpose, for rehearsing the covered-microphone moment.

Without devices, the whole demo runs in the simulated room:

```sh
pnpm gate:d          # Gate D: first screen, Register, the clinics patch and query, the children patch with the mic covered (about 1.5 min)
```

## Checks

```sh
pnpm typecheck
pnpm test           # unit tests: spike, simulator, library, server, protocol, corpus and dictionary
pnpm test:e2e       # Chromium: the spike and the phone with a fake microphone; Gate B and Gate D (console and phone in two tabs), integration tests 2 and 3, the byte HUDs against pnpm bench, a phone reload, and the phone app offline
```
