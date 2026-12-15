# Cicada demo film

Two cuts from the same scenes, voice and sounds:

- **Full**, 3:17, in `out/`: the whole story.
- **Short**, 1:59.9, in `out-short/`: the same eleven scenes with a tighter script, for
  entries that cap the video at two minutes. Its last proof card shows the other links
  (Wi-Fi and Bluetooth) instead of offline install.

A motion film that explains Cicada and shows a real run of the live app. It's built
from code: every frame is rendered from an HTML page, and every sound is either real
Cicada audio or synthesised here. Nothing comes from a stock library.

| Layer | Source |
|---|---|
| Voice | Kokoro-82M, voice `af_heart`, through `kokoro-onnx` (`narration.py`) |
| Chirps | Real ggwave frames from Cicada's modem, AUDIBLE_FAST with DSS (`chirps.ts`) |
| Effects and music | Synthesised in `sound.py`: 22 effects, plus a D minor bed at 100 BPM that follows the scenes |
| Demo footage | Screenshots of a full demo on https://cicada-pi.vercel.app, two tabs over the broadcast transport (`capture/capture.mjs`), shown as a labelled time-lapse |
| Motion | `scenes/` (one deterministic page, `render(t)`), stepped frame by frame in Chromium by `render.mjs` |

One cue sheet (`out/cues.json`) times the picture and the sound, and one events list
(`scenes/events.js`) places each effect and chirp. The on-screen sound arcs and the mix
read the same list, so they stay in sync.

## Build

Needs Node 22, pnpm install at the repo root, ffmpeg, and a Python 3 venv with
`kokoro-onnx soundfile scipy numpy`. Get the Kokoro model files `kokoro-v1.0.onnx` and
`voices-v1.0.bin` from the kokoro-onnx GitHub releases (model-files-v1.0) into `<models>`.

```sh
python video/narration.py <models> video/out           # voice clips + narration.json
python video/cues.py video/out                         # cue sheet
pnpm exec tsx video/chirps.ts video/out/sfx            # real chirps
node video/capture/capture.mjs                         # live-app capture (about 3.5 min)
node video/build.mjs                                   # bundle the film page
node video/render.mjs stills 13.8,104,157              # check frames (out/stills)
node video/render.mjs video 3                          # picture.mp4, 3 workers (about 6 min)
python video/sound.py                                  # mix.wav, -14 LUFS, -1 dBTP
ffmpeg -i video/out/picture.mp4 -i video/out/mix.wav -map 0:v -map 1:a -c:v copy \
  -c:a aac -b:a 256k -movflags +faststart -shortest video/out/cicada-demo.mp4
```

### The short cut

The short cut reuses the full cut's chirps and live-app capture, so build the full cut's
`out/sfx` and `out/capture` first. Then:

```sh
mkdir -p video/out-short/sfx && ln -sfn ../out/capture video/out-short/capture
for f in video/out/sfx/*; do ln -sfn ../../$f video/out-short/sfx/$(basename $f); done
python video/narration.py <models> video/out-short short
python video/cues.py video/out-short
VIDEO_OUT=out-short node video/build.mjs
VIDEO_OUT=out-short node video/render.mjs video 4
VIDEO_OUT=out-short python video/sound.py
ffmpeg -i video/out-short/picture.mp4 -i video/out-short/mix.wav -map 0:v -map 1:a -c:v copy \
  -c:a aac -b:a 256k -movflags +faststart -shortest video/out-short/cicada-demo-2min.mp4
```

Each scene keeps the same number of sentences in both cuts, so the picture's anchors hold.
Where an animation used a fixed offset that a shorter line can't fit, it now scales with
the sentence (`step`, `frameAt` and `barsAt` in `scenes/events.js`); the full cut's timings
are unchanged.

## Honesty notes

- The demo footage is a real run of the live site, but over the broadcast transport (two
  browser tabs), not over the air. It is sped up, and the film labels it TIME-LAPSE.
- The proof figures (10/10 at 1 m, 99.5% recovery at 30% loss) come from the simulated
  room and link tests. The film says "in simulation" and marks them as such.
- The byte figures come from `docs/bench-bytes.json`.
- The short cut's "any link" card says what is tested: Wi-Fi in a browser test with two
  phones; Bluetooth not yet on a real radio.
