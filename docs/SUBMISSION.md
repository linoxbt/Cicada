# Submission kit (SPEC §18)

Everything for the Burn The Chat entry, in one place. Text in this file is ready to paste, except where it says the owner fills it in.

## Entry fields

| Field | Value |
|---|---|
| Name | Cicada |
| One-liner | AI interfaces that travel over sound to phones with no internet, built on OpenUI Lang |
| Track | Wildcard |
| Repo | the public GitHub URL of this repository (the owner makes it public before submitting) |
| Demo video | the 1-minute cut (below) |
| Try-it link (optional) | left out under the default hosting decision: the sender and receiver run on the laptop (PHASES, Phase 7) |

## X post draft

From SPEC §18. Rewrite it in your own voice before posting; keep the tag, the video and the repo link.

> Built Cicada for @openuidev Burn The Chat.
>
> The phone in this video has no internet. The AI's interface reaches it through sound, line by line, and keeps working when packets get lost.
>
> Works because OpenUI Lang renders whatever arrives, in any order.
>
> Sound on 🔊 [video] [repo link]

## Video shot lists

Record on the real devices after a clean rehearsal of [DEMO.md](DEMO.md). Keep sound on in both cuts: the chirps are the point.

**1-minute cut** (for the post and the entry). The first screen takes about 65 s on the air, so this cut skips most of the transmission. The 2-minute cut shows it whole.

| Time | Shot | Caption |
|---|---|---|
| 0–5 s | Phone close-up: airplane mode on, the **Offline** badge in the top bar | "This phone has no internet." |
| 5–25 s | The laptop chirps; the form builds on the phone card by card; the byte counter visible | – |
| 25–35 s | Fill the form on the phone | "0 bytes: runs on the phone." |
| 35–45 s | Type "Add a field for children under five" on the laptop; a hand covers the phone's mic; the form stays without the new field; uncover; the field fills in | "Lost packets, healed by name." |
| 45–60 s | Register; the phone chirps back; the household number, then the clinic table | End card: "Cicada · AI interfaces over sound · built on OpenUI." |

**2-minute walkthrough:** the whole [DEMO.md](DEMO.md) run in one take, with the laptop's HUD in frame. Use the timings in its script table.

## Numbers to quote

Only numbers measured in this repository; each links to where it comes from. Re-check them after the real corpus and the device runs, and use the device numbers once they exist.

| Claim | Number | Source |
|---|---|---|
| First screen, OpenUI against JSON, raw | 873 B against 3,190 B | [BENCHMARKS §10](BENCHMARKS.md#10-bytes-openui-against-json-phase-5-m10) |
| A follow-up patch against resending the screen as deflated JSON | 53 B against 834 B (6%) | same |
| Recovery at 30% loss | 99.5% of 200 runs | [BENCHMARKS §7](BENCHMARKS.md#7-link-recovery-phase-3-m7) |
| First screen time on the air | about 65 s at about 11 B/s (simulated room) | [BENCHMARKS §7](BENCHMARKS.md#the-first-screen-is-over-the-45-s-target-a14) |

Say plainly that the compressed numbers come from a stand-in corpus until the held-out run, and that the over-the-air results so far are from a simulated room.

## Before submitting (owner)

These need the owner's accounts or devices. They are also listed under each phase's Owner in [PHASES.md](PHASES.md).

- [ ] Nebius credits, so the model can be chosen (M2), replay recorded from real runs, and the corpus, dictionary and held-out byte table built (M5). The dictionary freeze is due Dec 16.
- [ ] A laptop and an Android phone with Chrome: Gate A ([BENCHMARKS §3](BENCHMARKS.md#3-over-the-air-gate-a)), Gate C ([GATE_C.md](GATE_C.md)), the demo rehearsal and the physical test matrix ([BENCHMARKS §13](BENCHMARKS.md#13-physical-test-matrix-spec-16)).
- [ ] Burn The Chat registration, and the Discord question about prize eligibility.
- [ ] The brief for Tell, the backup project.
- [ ] Record both videos, make the repository public, post on X, submit the entry.
