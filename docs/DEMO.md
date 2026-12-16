# Demo script and rehearsal

The demo (SPEC §14, with A10): a flood-relief volunteer registers a household on a phone in airplane mode. The laptop's model builds the screen; it travels to the phone as sound, and the phone's taps travel back the same way. About 2 minutes 30 seconds.

**Gate D** (SPEC §17, Dec 17) is this script, run end to end once on the real devices. If it fails on Dec 17: cut the patches, and keep the form, Register and the NACK recovery.

What has run without devices (details in `docs/BENCHMARKS.md` §11):
- **In the browser, over a simulated channel:** the whole script, with frames lost and duplicated (`apps/receiver/e2e/gate-b.spec.ts`, "Gate D").
- **In the simulated room, as sound:** the whole script at 1 m, 8 of 8 trials (`pnpm gate:d`, report in `docs/bench-sim/gate-d.md`). The demo takes about 116 s on the air.

## Once, while the phone is online: install the phone app

The phone runs the receiver as an installed app (M11), so it opens in airplane mode. Chrome installs a web app only from a secure origin with a certificate it trusts, and the laptop's HTTPS certificate is self-signed, so use one of these.

**A. Over Wi-Fi, with one Chrome flag (no cable).**
1. On the laptop: `CICADA_HTTP=1 pnpm receiver:preview`. It builds the phone app and serves it on port 4174 over plain HTTP.
2. On the phone, open `chrome://flags/#unsafely-treat-insecure-origin-as-secure`, enter `http://<laptop address>:4174` (for example `http://192.168.1.20:4174`), set it to Enabled, and relaunch Chrome. Chrome then treats that address as secure: the microphone and the app install both work.
3. On the phone, open `http://<laptop address>:4174/phone/`.

**B. Over a USB cable.** With USB debugging on and `adb` installed on the laptop:
1. On the laptop: `CICADA_HTTP=1 pnpm receiver:preview`, then `adb reverse tcp:4174 tcp:4174`.
2. On the phone, open `http://localhost:4174/phone/`. Chrome treats `localhost` as secure.

Then, either way:
4. Wait about 10 seconds, so the app finishes caching itself, then use Chrome's menu: **Add to home screen** (or **Install app**).
5. Open Cicada from the home screen. Tap **Start listening** and allow the microphone.
6. Switch on airplane mode, close the app, and open it again from the home screen. It must load, with the **Offline** badge in its top bar. If it doesn't, turn airplane mode off, open it once more, wait, and repeat.

The phone app has the four `CICADA_*` sound settings built in. **If `.env` changes, repeat steps 1, 3 and 5 while online**: the app updates itself when it is next opened online. Its Details sheet shows the settings it runs, which must match the laptop's top bar.

## Before each run, on the laptop

1. In three terminals:
   ```
   pnpm server          # or: pnpm server:replay  (recorded programs, no model or key)
   pnpm receiver
   pnpm sender
   ```
   `pnpm server` needs the Nebius key and credits (Phase 1). Until then, rehearse with `server:replay`: it sends the three reference programs of this script.
2. Open `https://localhost:5173`. In the Transport menu choose **sound (speaker, mic)** and allow the microphone.
3. Press **Reset**. It starts a new session and restarts the demo data, so the household is H-0042 again.
4. Laptop volume about 80%. Phone flat on the table, screen up, 1 m from the laptop's speaker, airplane mode on, the Cicada app open and listening.

## The script

| Time | Do | The audience sees |
|---|---|---|
| 0:00 | Show the phone's airplane mode and the app's **Offline** badge | No network on the phone |
| 0:10 | On the laptop, type "I'm a flood relief volunteer in Ward 4. Register a household." and press **Send** | The model writes on the laptop; chirps start |
| 0:15 | — | The phone shows the header within seconds, then the form, field by field; both byte counters climb. The first screen takes about a minute |
| 0:50 | On the phone, fill in the form: name, phone, change **People** to 5+, pick **Water** | Both byte counters stay where they were: typing costs nothing on the air |
| 1:10 | Tap **Register** | The phone chirps a short burst; "Registered, Packs: 3" appears about 6 s later, and the laptop's turn log shows "RPC register_household → H-0042" |
| 1:25 | — | The phone sends the tap; the laptop writes a patch; a clinic table appears under the form, with the typed values kept |
| 1:50 | Type "Add a field for children under five" and press **Send**. **Cover the phone's microphone with a finger while the second card plays**, then uncover | The form stays, without the new field; the status says "Waiting for 1 card"; the phone chirps a NACK; the field appears |
| 2:15 | Point at the byte counters | Bytes over the air against the same screens as JSON, raw and deflated |
| 2:30 | Close | "No internet. No data plan. Just sound." |

**Covering the microphone at 1:50.** The patch is three cards: `$ch`, then `fCh` (the new field), then `frm` (the form, now listing the field). The laptop's strip of cards (under the mirror) shows each card as it plays. Cover the phone's microphone (its bottom edge) while `fCh` plays, about 2 seconds, and uncover as soon as the next card starts. In the simulated room this lost `fCh` every time, and one NACK brought it back.

**Rehearsing without a hand.** The console's **Lose statement** control (under the Frames log) drops one card on purpose: type `fCh`, press **Arm**, then send the patch. The laptop stays silent for that card's first transmission only, which is what the phone would hear with its microphone covered. Leave it disarmed for the real demo.

## Pass or fail (Gate D over the air)

- **Pass:** every row of the script happens as described, once, end to end. In particular: one household (H-0042), the clinic table under the form with the typed values kept, and the new field arriving after the NACK.
- **Fail:** any step that does not finish. Note which one, press **Copy log** on both devices, and keep the logs (`docs/bench/gate-d-laptop-<date>.json`, `docs/bench/gate-d-phone-<date>.json`). Then try the Gate C fallbacks in `docs/GATE_C.md` ("Pass or fail"), in order. If it still fails on Dec 17, cut the patches: the demo becomes the first screen, the form, Register and the NACK recovery.

## If something is off

- **Register shows an error after about 45 s:** the tool call or its answer kept getting lost. The phone retries three times, 5 s apart. Move the phone closer and tap Register again; the server never records the same tap twice.
- **The clinic table never appears:** the laptop didn't hear the tap. Its turn log shows every tap it heard, as `< ACTION …`.
- **"1 card could not be received":** the NACK rounds ran out. Send the follow-up again; the phone keeps everything else.
- See also "If something is off" in `docs/GATE_C.md`.

## Optional: a room of phones, by Wi-Fi or Bluetooth (A18)

The main demo is one phone over sound. To show that the same bytes run on any link, after it:

1. **Wi-Fi.** On the console, choose **nearby (Wi-Fi + Bluetooth)** in the Transport menu, then **Reset**. Turn on the laptop's hotspot (or put the laptop and the phones on one Wi-Fi network). Each phone scans the QR code in **05 Phones**, accepts the self-signed certificate once, and shows "Connected over Wi-Fi". Press **Find phones**; every phone appears in the roster with its own number.
2. Press **Send**. Every phone shows the screen within seconds. Fill a name on one phone and tap **Register**: the clinic table appears on that phone only.
3. **Bluetooth** (only if the server was started with `CICADA_BLE=1`, see `docs/PHASES.md` Phase 8). On a phone with the installed app, airplane mode on and Bluetooth on: tap **Use Bluetooth instead**, pick "Cicada". It joins the same roster as the Wi-Fi phones.

Wi-Fi and Bluetooth need the laptop's own server (`pnpm dev`); the hosted site has no hub.
