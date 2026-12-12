# Cicada

AI interfaces that travel over sound to phones with no internet, built on OpenUI Lang.

- Build spec: [docs/SPEC.md](docs/SPEC.md)
- Build phases: [docs/PHASES.md](docs/PHASES.md)
- Measured numbers: [docs/BENCHMARKS.md](docs/BENCHMARKS.md)

## Requirements

Node 20 or later and pnpm 10 (`corepack enable`).

## Audio spike (Phase 0)

```sh
pnpm install
pnpm spike          # HTTPS on the LAN: open https://<laptop-ip>:5173/audio-spike.html on laptop and phone
pnpm spike:bench    # ggwave reliability with no air, as a markdown table
pnpm spike:build    # static build in dist/audio-spike/
```

The over-the-air procedure is in [docs/BENCHMARKS.md](docs/BENCHMARKS.md#3-over-the-air-gate-a). Tested on Android Chrome first; iOS Safari is untested.

## Checks

```sh
pnpm typecheck
pnpm test           # unit tests, including ggwave encode → decode in Node
pnpm test:e2e       # Chromium with a fake microphone playing a recorded sweep
```
