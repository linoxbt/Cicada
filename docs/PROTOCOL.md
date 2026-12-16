# Cicada wire protocol v2

This is the reference for `packages/protocol`: every byte that goes over the air between the laptop (sender) and the phone (receiver). SPEC §9 and §10 define it. This document describes what the code does, including details the spec leaves open, and the byte examples in it are checked by `packages/protocol/src/protocol-doc.test.ts`.

## Frames

Every transmission is one frame: a 6-byte header, a payload, then a 1-byte CRC. Version 2 (A18) added byte 5, `peer`, so many phones can share one channel; version 1 frames are rejected. A frame is at most `frameMax` bytes. `frameMax` is configured on the sender (`CICADA_FRAME_MAX`, 120 from the simulated Gate A) and announced in HELLO. The encoder refuses anything longer, because ggwave would send it without complaint. The hard ceiling is 140 bytes, ggwave's variable-length limit.

| Byte | Bits | Field | Values |
|---|---|---|---|
| 0 | 7–6 | `ver` | `10` |
| 0 | 5 | `dir` | 0 sender → receiver, 1 receiver → sender |
| 0 | 4–0 | `type` | see below |
| 1 | | `session` | random, non-zero, chosen by the sender |
| 2 | | `msgId` | message number (see Sessions) |
| 3 | | `seq` | statement index for STMT, call id for RPC frames; on other types a copy number, 0 on the first copy (A16), which receivers ignore |
| 4 | 7 | `patch` | 1 on every frame of an edit-mode patch |
| 4 | 6–5 | `codec` | 0 raw, 1 codec A, 2 codec B (not built), 3 invalid |
| 4 | 4 | `last` | 1 on the final fragment |
| 4 | 3–0 | `frag` | fragment index 0–15 |
| 5 | | `peer` | sender → receiver: 0 every phone, 1–254 one phone. Receiver → sender: the sending phone's own address, 1–254. 255 is never valid |
| 6 … n−2 | | payload | up to `frameMax − 7` bytes |
| n−1 | | CRC-8 | poly 0x07, init 0, no reflection, no final XOR (CRC-8/SMBUS), over bytes 0 to n−2 |

### Types and directions

| Code | Type | Direction | Payload |
|---|---|---|---|
| 0x01 | HELLO | S→R | `libHash[4] dictId[1] dictHash[4] protocolId[1] frameMax[1] phones[1]` (12 B) |
| 0x02 | HELLO_ACK | R→S | HELLO's 12 bytes echoed, `ok[1]`, then the phone's `nonce[4]` (17 B) |
| 0x03 | STMT | S→R | one statement, or one fragment of it |
| 0x04 | END | S→R | `count[1] mode[1] programHash[4] phones[1]` (7 B), or the same plus one padding byte `0xA5` (8 B) [A19] |
| 0x05 | ACK | both | empty |
| 0x06 | NACK | R→S | missing-statement bitmap; empty means "resend END". Without END the bitmap holds the gaps below the highest statement heard [A19] |
| 0x10 | ACTION | R→S | codec A JSON `{t,m,c,f}` |
| 0x11 | RPC_CALL | R→S | codec A JSON `{n,a}`; `seq` is the call id |
| 0x12 | RPC_RESULT | S→R | codec A JSON `{ok,d}` or `{ok,e}`; `seq` is the call id |
| 0x1F | ERROR | both | `code[1]` then UTF-8 text, cut at a character boundary to fit |

0x07 (PACK) is reserved and not built (A1). A frame whose type travels in the wrong direction, such as a STMT with `dir = 1`, is rejected when it is decoded, like an unknown type.

### Decoding

`parseFrame` checks, in order, length (at least 7 bytes, at most `frameMax`), CRC, version, codec ≠ 3, a known type, the direction and the peer (0 or 255 from a phone, 255 from the laptop). It returns the reason for a rejection (`short`, `long`, `crc`, `version`, `codec`, `type`, `direction`, `peer`) for the frame log. `decodeFrame` is the spec's signature: the frame, or `null`. The payload is copied, so the receive buffer can be reused.

The CRC catches every single-bit error (tested over random frames). It lets about 1 in 256 random corruptions through. The program hash in END catches those for statements.

### Fragmentation

A payload larger than `frameMax − 7` is split into chunks of exactly that size. Each chunk has the same header, with `frag` 0, 1, … and `last` on the final one. More than 16 fragments is error 0x04 ("statement too large"). An empty payload is one empty frame.

`FragmentBuffer` reassembles one `(session, dir, type, msgId, seq)` in any arrival order. It ignores duplicates and returns the payload exactly once, as soon as every fragment up to `last` is present. A fragment that contradicts the known `last`, or arrives in the other encoding (A16), restarts collection from that fragment.

### Control payloads

- **HELLO / HELLO_ACK.** `libHash` is the first 4 bytes of the library hash, and `dictHash` the first 4 bytes of `dict-v1.sha256`. The receiver compares only the library and the dictionary. A library mismatch is reported before a dictionary mismatch. `protocolId` and `frameMax` are echoed.
- **END.** `count` is at most 255, so seq values run 0–254. `mode` is 0 for a full program, 1 for a patch.
- **`phones`** (HELLO and END, A18): how many phones may answer this frame at once, so each spreads its reply over that many slots (see "Many phones"). 0 reads as 1.
- **ERROR 0x06, ADDRESS_TAKEN** (A18): the text is the 8 hex digits of the nonce of the phone that must pick a new address.
- **NACK bitmap.** `ceil(count / 8)` bytes. Statement *i* is bit `i & 7` of byte `i >> 3`, least significant bit first.

<!-- frame:nack -->
```
a6 5a 01 00 10 07 08 02 80
```

That NACK, from phone 7 (`0xa6` = version 10, dir 1, type 0x06; byte 5 `0x07` is the phone's address), session 0x5A, message 1, asks for statements 3 and 9 of a 14-statement message: byte `0x08` is bit 3, and byte `0x02` is bit 1 of the second byte (statement 9). The last byte is the CRC.

## Statements

### Splitting

`StatementSplitter` takes the model's text as it streams and emits each statement as soon as it is complete. It follows lang-core's own statement splitter, so the sender and the parser agree on boundaries:

- Strings use double or single quotes, with backslash escapes, and may span lines.
- A newline ends a statement only at bracket depth 0 and outside an open ternary.
- A line that starts with `?` (or with `:` inside a ternary) continues the statement above. So a statement is emitted when the next line's first character arrives, not at its own newline.
- `#` and `//` comments are dropped, and so are code fence lines, blank lines, and lines that do not start like a statement (`name =` or `$name =`), such as prose. A statement with nothing after `=` is dropped, as lang-core drops it.

The spec's description (emit at a top-level newline) matches for one-statement-per-line programs. These rules add multi-line ternaries, comments and single quotes, which lang-core accepts.

### Minify

Whitespace and comments outside strings are removed. A single space is kept only where two tokens would merge into different ones: two identifiers, keywords or numbers in a row, a number followed by `.`, and operator pairs such as `= =`, which would become `==`. Strings keep their exact source text. Token boundaries mirror lang-core's tokenizer, and the tests check that `parse(minify(s))` equals `parse(s)` for every example, stress and corpus statement.

<!-- frame:stmt -->
```
83 5a 01 01 10 00 68 64 72 3d 43 61 72 64 48 65 61
64 65 72 28 22 52 65 67 69 73 74 65 72 20 68 6f 75
73 65 68 6f 6c 64 22 2c 22 46 6c 6f 6f 64 20 72 65
6c 69 65 66 2c 20 57 61 72 64 20 34 22 29 4c
```

That is statement 1 (`seq` 0x01) of message 1 in session 0x5A, sent raw (codec 0) in a single frame (`0x10`: last, fragment 0) to every phone (byte 5, `peer`, is 0). Its payload is the minified text `hdr=CardHeader("Register household","Flood relief, Ward 4")`, 59 bytes; the frame is 66. With codec A the same frame carries the deflated bytes and has `codec = 01`, so byte 4 is `0x30`. Those bytes depend on the dictionary, so they are not shown here.

### Send order

The sender's queue (`SendQueue`) always sends the most urgent waiting statement next:

| Priority | Statements |
|---|---|
| P0 | `root` |
| P1 | statements `root` names, and `$variable` declarations |
| P2 | other components and expressions |
| P3 | `Query(...)` and `Mutation(...)` |
| P4 | literal arrays, objects and scalars |

Ties keep emission order. When `root` arrives after statements it names, those statements are promoted to P1 while they are still waiting.

### Program hash

The program hash is the first 4 bytes of SHA-256 over the minified statements joined with `\n` in seq order. The receiver hashes the statements it stored by seq, so arrival order does not matter. A mismatch is ERROR 0x03.

## Codec A

Codec A is raw deflate (pako 3, level 9) with a preset dictionary that both apps ship (`src/dict.generated.ts`, `DICT`). If deflate does not make a payload smaller, the raw bytes are sent with `codec = 0`. Decoding never throws: corrupt data or invalid UTF-8 returns `null`, and the statement is then recovered by NACK. Return-path payloads are `JSON.stringify` output through the same codec (`encodeJson` / `decodeJson`).

### The dictionary

`pnpm dict:build` builds `dict-v1.bin` from the corpus, deterministically:

1. Count every substring of 4–40 bytes, and the number of documents it appears in. Keep those found in at least 2 documents.
2. Score each by occurrences × (length − 3), roughly the bytes a deflate match saves.
3. Take strings greedily by score. Skip one already inside a chosen string, or one whose 8-byte pieces are mostly in the dictionary already (shifted copies of one long repeat). Drop a chosen string that a better one contains.
4. The JSON section comes first, at most 1 KB. Programs fill the rest, up to 8 KB. Within each section the most valuable strings go last, where deflate's match distances are shortest.

Held-out programs never feed the dictionary. `pnpm dict:build --check` and a unit test confirm that the committed dictionary is exactly what the committed corpus builds.

**Current state.** The corpus is a stand-in built from the spec's three hand-written reference programs, because the Nebius account has no credits yet (see PHASES, Phase 1 Owner). Codec A works and is tested on it. M5, the held-out check, needs the model corpus: `pnpm corpus:gen --model <id>`, then `pnpm corpus:json` and `pnpm dict:build`, before the Dec 16 freeze. Any change after the freeze bumps `dictId`.

## Sessions and message ids (A5)

- **Session.** The sender picks a random non-zero byte at start and a different one on Reset. Until a HELLO_ACK with `ok = 1` arrives for the current session, the sender sends HELLO (msgId 0) before each message, again before every 4th statement, and once more before END (messages of more than one statement). HELLO_ACK `ok = 0` blocks the sender. The repeats exist because the receiver drops every frame of a session it has not adopted: with a single HELLO, a phone that missed it (a cough, or "Start listening" tapped a moment late) heard the whole message and kept none of it, and the laptop never heard from the phone (seen on a real phone on Dec 13). With the repeats such a phone loses at most the statements before the next HELLO and asks for them after END. The phone reports a session (`session` event) only when it is new, not on each repeat, and says "Hearing the laptop, waiting for its start signal" while it drops frames of an unknown session. On the first message this costs one 17-byte frame per four statements: the simulated first screen at 1 m went from 56 s to 63.5 s (64.6 s in Gate C under protocol v2, Dec 16). Once the session is confirmed it costs nothing.
- **Receiver.** With no session, the receiver accepts only HELLO. A valid HELLO is acknowledged, and its session adopted. A HELLO with a different session from the current one is a reset (`reset: true`), but only once it is **confirmed** (audit A5): the new session is held as pending until a second HELLO of that session or any other frame of it arrives. One corrupted HELLO that slips past the CRC (about 1 in 256 bad frames) would otherwise wipe the phone's screen. The confirming frame is processed right after the reset (`adopted`). A mismatching HELLO is answered with `ok = 0` and the error code, and the current session is kept. The phone saves the session byte with the base program and the form state (an OpenUI stored message in `localStorage`, `apps/receiver/src/persist.ts`), and saves it as soon as the session is adopted, not only when a message completes: the sender stops sending HELLO once it is answered, so a phone that forgot its session would never sync again. A saved state from another build (a different library hash) is dropped. Frames from another session, and each side's own echo (its own `dir`), are dropped.
- **Message ids.** Each side counts its own messages 1–255, wrapping to 1. Replies (ACK, NACK, HELLO_ACK, RPC_RESULT) carry the msgId of the message they answer, with the replier's `dir`. So a frame's type says whose counter its msgId belongs to (`msgIdOwner`), and `isReplyTo` matches a reply by type, direction and msgId.
- **Unfinished messages (audit A5).** While a message is still arriving, one frame with a different msgId no longer ends it: the receiver holds that frame and switches only when a second frame of the new msgId arrives, then replays the held one. A single corrupted msgId byte would otherwise cut the screen short.
- **Call ids.** The receiver allocates 0–255 per session, wrapping. The server's call key is `"<session>:<peer>:<msgId>:<callId>:<nonce>"`: two phones' calls with the same msgId and call id are different calls (A18), and the phone's nonce keeps a phone that took over a freed address from getting the old phone's cached result (audit A2). The phone saves its next msgId and call id with its identity, so after a reload it does not reuse numbers the laptop has already answered and get an old result back. The laptop forgets an inbound message after 2 minutes; the server's call cache holds 512 results for 10 minutes and forgets a failed call so it can be retried. `CallCache` runs each key's work once and gives duplicate calls the same result, even while the first run is still pending.

Any in-session receiver frame (an ACK, a NACK, an RPC_CALL) also marks the sender synced: a lost HELLO_ACK must not make the sender repeat HELLO forever.

## Many phones (A18)

Every phone has an **address**, 1–254, and a random 4-byte **nonce**. Both are picked at random the first time the phone page runs, and kept in `localStorage` (`cicada.phone.id`), apart from the saved screen. The address goes in byte 5 of everything the phone sends; the nonce goes in its HELLO_ACK.

- **Addressing.** The laptop sends to every phone (`peer` 0) or to one (its address). A phone drops a frame addressed to another phone (`other-peer` in its log) without counting it or showing "Hearing the laptop". With two or more phones, a tap is answered to the phone that tapped: its ACTION, the tool calls and the patch that follows are all addressed to it, and the server keeps that phone's own conversation (forked from the room's on first use; turns sent to every phone are copied into each fork). With one phone, the room is that phone: the answer to its tap joins the room's screen and conversation, as in v1, so a prompt typed next on the laptop is written with what the tap added.
- **Roster.** The laptop learns phones from their HELLO_ACKs and any other in-session frame. Two phones that picked the same address are told apart by their nonces: the laptop answers the newcomer with ERROR ADDRESS_TAKEN carrying the newcomer's nonce, and that phone moves to a new random address and answers again. A phone that does not answer two messages in a row is "away": the laptop stops waiting for it until it is heard again.
- **Reply slots.** A HELLO or END to every phone says how many may answer (`phones`). Each phone waits a random whole number of slots (0 to `phones − 1`, `replySlotMs` 2.5 s over sound) before its reply, so replies rarely collide. With one phone there is no wait and no random draw, so a single phone behaves exactly as in v1.
- **When a message is done.** The laptop listens for `ackWindowMs + (n − 1) × replySlotMs` after END and stops as soon as every phone it is owed by has answered. It resends the union of what the phones asked for, as many copies as the worst phone's NACK round needs; END goes to the one phone left when only one is. Phones that stay silent get END probes; then they are marked missed. A message is done when every phone still present has ACKed it.
- **Roll call.** "Find phones" on the console sends a HELLO to every phone with `phones` = roster + 2, so new phones answer in spread slots. On Wi-Fi and Bluetooth the laptop does this every 3 s while idle (`beaconMs`); over sound it costs air time and stays manual. A message to every phone when two or more are known also opens with a HELLO, so a phone that missed the last one rejoins.
- **Late joiners.** A phone that joins after the first screen has nothing to apply patches to: the console sends it the room's whole program, addressed to it, once.

Measured by `pnpm bench:phones` on a simulated channel (AUDIBLE_FAST air time, random loss per phone, 20 seeds each, first screen; [bench-sim/phones.md](bench-sim/phones.md)): 1 phone at 30% loss 20/20 complete, mean 103 s; 2 phones 19/20, 151 s (the miss: one phone completed after three NACK rounds still lacking one statement, and said so); 3 phones 20/20, 201 s; 5 phones at 20% loss 20/20, 220 s.

## Nearby links: Wi-Fi and Bluetooth (A18)

The same frames, in the same protocol, also travel over two faster links. Both go through a **hub** in the laptop's server process (`apps/server/src/hub.ts`), so the console has one "nearby" link for both:

```
console ──WebSocket /api/link?role=laptop── hub ──┬── WebSocket ?role=phone ── Wi-Fi phones
                                                  └── GATT bridge (ble.ts) ──── Bluetooth phones
```

- **Wi-Fi.** One binary WebSocket message is one frame. The hub passes the laptop's frames to every phone and each phone's to the laptop, and never reads them: addressing, recovery and version checks are the link's, as over sound. It caps a message at 256 bytes, a room at 64 phones and a connection at 200 frames a second, and drops connections that stop answering pings. Phones on the laptop's Wi-Fi network or hotspot open `https://<laptop>:5173/phone/?transport=wifi` (the console shows the address and a QR code); the console's dev server proxies `/api` with WebSockets to the server.
- **Bluetooth LE.** The laptop is a GATT peripheral named "Cicada" with service `6c0e0001-5c1a-4c1d-9a0e-c1cada000001`: a notify characteristic (`…0002`) carries the laptop's frames, a write characteristic (`…0003`) carries the phones'. Every frame is cut into chunks of at most 20 bytes, the smallest GATT payload: byte 0 is `first` (bit 7), `last` (bit 6) and a 6-bit chunk counter; byte 1 is a stream id, random per phone, so the laptop can separate two phones writing at once; then up to 18 bytes of the frame. A chunk out of turn drops its frame, and the link recovers it. The phone uses Web Bluetooth (Chrome on Android and desktop; not Safari) and reconnects to the same laptop by itself after a drop.
- **Timing.** Both links use `FAST_TIMING`: no frame gap or guard, a 1.5 s ACK window, 30 ms idle, 40 ms reply slots. In the browser test, two Wi-Fi phones had the first screen within seconds of Send, model replay included; on the in-process test the link alone took 0.12 s for three phones (against about a minute of air time over sound).
- **Who may join (audit A8).** The hub accepts upgrades on `/api/link` only, and only when the `Origin` header's host matches `Host`. The `laptop` role is accepted only from the laptop itself (a loopback or own LAN address); a newer laptop socket replaces the older one. A phone needs the hub's join key, a random value made at server start, unless it connects from the laptop itself. The console puts the key in the join URL and QR code (`&key=…`), and the phone page passes it on. Without it, anyone on the same Wi-Fi could join the room or impersonate the laptop.
- **Not on Vercel.** A serverless function cannot hold sockets or a radio. `/api/health` reports `local.wifi`, `local.bluetooth`, the LAN addresses and connected phones, and the hosted console says the nearby link needs the laptop's own server.

## Link engines and recovery (A13)

`packages/link` holds both ends: `SenderLink` and `ReceiverLink`. They run on any `Transport` and any `Clock`, so the property tests and `pnpm bench:link` use the same code as the apps, on virtual time. Defaults are `DEFAULT_TIMING` in `packages/link/src/timing.ts`.

**Sender scheduling.** One job at a time, in this order: resends, then replies (ACK, RPC_RESULT), then the next message. A message's statements are never interleaved with another message. Frames are spaced 150 ms apart. Nothing is sent while the channel is busy, and the first frame waits a 300 ms guard after the channel goes quiet.

**Receiver replies.** The receiver holds every outgoing frame while the current message has no END and its last frame is less than 8 s old. Its ACK or NACK decision is made at transmit time, after 1.5 s of quiet plus a random 300–900 ms backoff if the channel was busy, so a statement that lands during the wait is not asked for again.

**What counts as a NACK round.** A NACK round counts toward the limit of 3 only once it is *answered*: a requested statement arrives (or END, for an empty NACK). An unanswered NACK, because it was lost or because the resend was lost, is sent again, up to 5 times in a row. After 3 answered rounds or 5 unanswered NACKs, the receiver completes the message with what arrived and reports the gaps ("1 card could not be received").

| Event | Sender's answer |
|---|---|
| NACK round *n* (missing list) | each missing statement *n* times (at most 3), then END *n* times |
| empty NACK (END lost) | END, the same number of copies |
| no ACK or NACK within 6 s after END | END probes: probe *n* sends END *n* times, at most 3 probes |
| not synced (HELLO_ACK never seen) | wait 8.4 s (the receiver's longest silence: 8 s stall + 1.5 s idle + 0.9 s backoff + 4 s, minus the 6 s window), then resend HELLO, every statement and END; at most 3 times |
| a repeated END for a finished message | the receiver ACKs it again |
| ACK for a message | resends still queued for it are dropped, and one in progress stops after its current frame |
| the same NACK copy heard twice (same `seq` copy number and bitmap) | answered once |
| a repeated RPC_CALL | the cached RPC_RESULT, never a second run |

**Return path.** ACTION and RPC_CALL are retried 3 times, 5 s apart, until the ACK (or RPC_RESULT) arrives. A tool call fails after 45 s, and OpenUI shows the tool error. The ACTION payload is `{t, m, c, f}`: `t` is `"c"` for `@ToAssistant`, otherwise the action type; empty fields are left out, and so is every form field still at the value its `$variable` declares (the laptop holds the program, so it restores them). `open_url` never leaves the phone. Both the receiver app and the console's loopback phone build these bytes with `packages/link/src/phone.ts`.

**Every copy sounds different (A16).** In one room the same bytes make the same sound, and the room's echoes and dead spots treat it the same way each time: a frame that failed once tends to fail on every identical copy. The simulated Gate D found tool-call exchanges, and once an END (16 copies), lost on every copy while the frames around them got through. So no retransmission repeats the previous copy's bytes:
- **Statements, RPC_CALL and RPC_RESULT** alternate between their two encodings, codec A and raw, but only when the other encoding needs no extra fragment (each extra frame is one more chance to lose the lot). The first transmission is always the smaller one. A receiver that holds fragments in one encoding and gets a fragment in the other starts that payload over (`FragmentBuffer`).
- **Control frames** (HELLO, HELLO_ACK, END, ACK, NACK, ERROR) carry a copy number in `seq`: 0 on the first copy of that frame, then 1, 2, … (mod 256), counted per session, type and message. `seq` is "otherwise 0" for these types and neither engine reads it, so the layout does not change.
- **END alternates its length (A19).** The copy number changes only two of END's 14 bytes, and that was not enough: in the simulated Gate D after the audit (seed 17846), the phone missed all 20 copies of one END while hearing the laptop's other frames at the same level, so it never learned the count, and its empty NACKs only brought more of the same END. Repeats of END now alternate between the 7-byte payload and an 8-byte one with a padding byte `0xA5`, which the receiver ignores. A different length moves every tone of the frame. The first END of a message is always the 7-byte form.
- **A NACK without END lists the gaps it knows (A19).** A statement missing below the highest one heard is certainly missing, so the phone asks for it at once instead of only for END. The bitmap needs no count; the laptop's resend round ends with END as always.

Measured on simulated air (200 seeded runs per loss rate, 20% reorder, 10% duplication) in [BENCHMARKS.md §7](BENCHMARKS.md#7-link-recovery-phase-3-m7).

## Audio transport (Phase 4)

`packages/transport-audio` carries frames as sound. `AudioTransport` runs on an `AudioIO`: `WebAudioIO` in the browser, or `SharedAir` in Node (a perfect wire in its tests, the simulated room for `pnpm gate:c`). The browser and the simulation run the same transport and link code.

- **One transmission per frame**, encoded at once and played in order. The link spaces frames 150 ms apart. `mtu` is `CICADA_FRAME_MAX`.
- **One decoder**, in the deployment's DSS mode, listening to the one configured protocol (A11, A12). It decodes the device's own sound too, and the link drops frames with its own `dir`, as on the loopback transport.
- **Busy** means this side is playing, or its microphone hears sound in the protocol's band. That band is 1.8–8 kHz for the audible protocols and 13–20 kHz for ultrasound, isolated with 4th-order filters. A chunk counts as loud when its smoothed band level is 3.2 times the quietest level of the last 15 s. Three loud chunks in a row raise busy; it drops 250 ms after the last loud chunk. While the device plays, and for 600 ms after, its own sound is not counted and does not teach the floor. The spec's "idle after 1.5 s" is the link's wait (`idleMs`), which starts when busy drops.
- **Settings** come from the four `CICADA_*` lines in `.env`. The server validates them at start and reports them in `/api/health`; the console uses those. The phone builds them in from the same `.env`, and its URL can override them.
- **In the browser:** the microphone has echo cancellation, noise suppression and auto gain off. Capture runs in an AudioWorklet in chunks scaled to the sample rate. The phone starts only after its "Start listening" tap, and holds a screen wake lock while it listens.

## Differences from the spec text

| Spec | Code | Why |
|---|---|---|
| `export const enum FrameType` | a `const` object and a matching type | The same `FrameType.STMT` call sites. Isolated-module builds (Vite, esbuild) do not inline enums across files. |
| `encodeA` returns `codec: "raw" \| "A"` | returns the frame codec number (0 or 1) | It goes straight into the header field. |
| `varint` in the package | not built | Only PACK and codec B use it, and neither is built. |
| Decoder rejects bad CRC, version, length, codec 11 | also rejects unknown types (including PACK) and impossible directions | A v1 receiver must never half-handle one. |
| Splitter emits at a top-level newline | also handles multi-line ternaries, comments and single quotes | These are lang-core's own rules. |
| Retransmit store and NACK handling live in `apps/sender`; reassembly and timers in `apps/receiver` | both engines in `packages/link` | One implementation for the apps, the property tests and the benchmark. |
| "After 3 NACK rounds, stop asking" (§12) | 3 *answered* rounds, plus up to 5 unanswered NACKs; resends repeat statements more on later rounds | The first version, which counted every NACK and resent each statement once, recovered fully in only 23% of 30%-loss runs (A13). |
| Program hash with WebCrypto | a synchronous SHA-256 in `sha256.ts` | An async digest never resolved under the virtual clock; both give the same bytes (tested). |
| Retransmissions repeat the frame (§12) | every copy differs: the other encoding, or a copy number in `seq` for control frames | Identical copies fail identically in a given room (A16). |
| Frames over `frameMax` are rejected | the receiver accepts any frame up to 140 B (`FRAME_LIMIT`) | A phone and laptop with different `CICADA_FRAME_MAX` would otherwise drop each other's frames silently. The encoder still holds the sender to its own `frameMax`. |
| Codec A inflates any payload | inflated output is capped at 64 KB (`MAX_DECODED_BYTES`) | A corrupt or hostile payload could otherwise inflate to many megabytes on the phone. |
| A version mismatch blocks the sender | it leaves that phone out of the room; only a laptop with no synced phone at all is blocked | One phone on an old build must not stop the other phones. |
| Busy: "below the threshold for 1.5 seconds means idle" (§11) | the transport drops busy 250 ms after the last loud chunk; the link then waits 1.5 s of quiet before replying | One idle rule, in the link, for every transport. The loopback and broadcast transports report busy the same way. |
| RMS above "a threshold" | the band level against an adaptive noise floor (3.2 times the quietest smoothed level of the last 15 s) | A fixed threshold is wrong in some room. Measuring only the protocol's band ignores rumble and most voice energy. |
