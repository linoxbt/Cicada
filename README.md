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
pnpm dict:build                # codec A dictionary; --check verifies the committed one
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

## Checks

```sh
pnpm typecheck
pnpm test           # unit tests: spike, simulator, library, server, protocol, corpus and dictionary
pnpm test:e2e       # Chromium: the spike with a fake microphone, and Gate B (console and phone in two tabs)
```
