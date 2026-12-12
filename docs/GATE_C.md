# Gate C over the air: checklist

Gate C (SPEC §17, Dec 15): **the full first screen over the air at 1 m, with 90% or more of its frames arriving first time.** If it fails, stop and decide about Tell (SPEC §20 rule 13).

The agent has run Gate C through the simulated room (`pnpm gate:c`; results in `docs/BENCHMARKS.md` §9). This checklist is the same test on real devices, for whenever a laptop and an Android phone are available. It takes about 15 minutes.

## You need

- A laptop running Chrome, with its speakers on, and this repository with `pnpm install` done.
- An Android phone running Chrome, on the same Wi-Fi as the laptop for the first page load. After that, the phone can go into airplane mode.
- A quiet room and a table. Measure 1 m between the laptop's speaker and the phone's bottom edge (where its microphone is).

## Settings

The four `CICADA_*` lines in `.env` choose the sound settings: protocol, DSS, volume and frame size (A12). Both apps read the same file. **If you change `.env`, restart `pnpm receiver` and reload the phone page**, because the phone builds the settings in. Leave them at the defaults unless the Gate A run picked others.

## Steps

1. On the laptop, in three terminals:
   ```
   pnpm server:replay
   pnpm receiver
   pnpm sender
   ```
   `server:replay` serves the recorded demo programs, so no model or key is needed.
2. On the laptop, open `https://localhost:5173`. Accept the self-signed certificate warning.
3. Find the laptop's address on the Wi-Fi (for example `192.168.1.20`). On the phone, open `https://<that address>:5173/phone/` and accept the certificate warning.
4. On the phone, tap **Start listening** and allow the microphone. The status bar says "Listening". The dot next to it flickers when someone talks near the phone.
5. Optional: put the phone in airplane mode now. The page keeps working.
6. On the laptop, choose **sound (speaker and microphone)** in the Transport menu and allow the microphone. The top bar shows `mic on` and the settings, which must match the phone's (Details sheet, "Audio").
7. Set the laptop's volume to about 80%. Put the phone flat on the table, screen up, 1 m from the laptop.
8. On the laptop, press **Send** with the default prompt. Keep the room quiet for about a minute.
9. Watch the phone. The header appears first, then the form fills in, field by field. The status bar ends with "Received N bytes in T s". The laptop's top bar turns to "Phone in sync" when the phone's ACK arrives.
10. On the laptop, press **Copy log** (under Frames) and paste it into a file, `docs/bench/gate-c-laptop-<date>.json`. On the phone, open **Details**, press **Copy log**, and send that text to the laptop (for example by email once the phone is back online) as `docs/bench/gate-c-phone-<date>.json`.
11. Repeat steps 8–10 twice more: press **Reset** on the laptop first each time.

## Pass or fail

- **Pass:** in each of the 3 runs, the full form appears on the phone, and the laptop's frame log shows no resent statements ("resent" chips in the strip) in at least 2 of the 3 runs. With 14 statement frames per run, 90% first-pass means at most 1 resent frame per run on average.
- **Fail:** the form never completes, or most runs need resends. Then try, in order:
  1. Laptop volume to 100%, and the phone at 0.5 m. If that passes, the demo uses 0.5 m.
  2. If the room echoes (bare walls, hard floor: a clap rings for most of a second), set `CICADA_PROTOCOL=ULTRASOUND_NORMAL` in `.env`, restart `pnpm server:replay` and `pnpm receiver`, reload both pages, and repeat. In the simulated live room this was the only setting that worked; the first screen takes about 75 s.
  3. Otherwise set `CICADA_PROTOCOL=AUDIBLE_NORMAL` the same way, and repeat.
  4. Stop and report: Gate C failed. Paste both logs in the report.

## If something is off

- **"Waiting for phone" never changes:** the phone's replies don't reach the laptop. Check that the phone's volume is up, and that its media volume isn't muted.
- **The phone's dot never moves:** the microphone is blocked. Open Chrome's site settings for the page, allow the microphone, and reload.
- **The phone says "This phone has a different Cicada version":** the phone page is stale. Reload it while the phone is online.
- **The screen sleeps:** the Details sheet says whether the screen is "kept on". If it says "may sleep", raise the phone's screen timeout for the test.
