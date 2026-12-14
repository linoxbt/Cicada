"""Narration for the Cicada demo video: Kokoro-82M, voice af_heart.

Each scene is a list of sentences. Every sentence is rendered on its own, so the cue sheet
knows exactly when each one starts and the visuals can land on the words.

Usage: python video/narration.py <models dir> <out dir>
Writes <out>/voice/<scene>-<n>.wav and <out>/narration.json.
"""
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

# Spelled for the voice: "Open U I", "G G wave", "Jason".
SCENES = [
    ("open", 1.2, [
        "Listen.",
        "That sound is a user interface.",
        "A form, a button, a table, carried through the air.",
        "No Wi-Fi. No cell signal. No cable.",
        "This is Cicada.",
    ]),
    ("problem", 0.8, [
        "When a flood takes down the towers, relief volunteers still carry phones.",
        "But the apps on those phones need a network to get a new screen, and the network is the first thing to go.",
        "At the relief post, one laptop still has a link.",
        "The phone in the volunteer's hand has nothing.",
    ]),
    ("idea", 0.8, [
        "Cicada bridges that last meter with sound.",
        "An AI model on the laptop writes the interface the volunteer needs.",
        "Cicada turns it into short chirps and plays them through the laptop's speaker.",
        "The phone, in airplane mode, hears them, and builds the screen as they arrive.",
    ]),
    ("how", 0.8, [
        "Under the hood, the model writes Open U I Lang, a compact language for interfaces, one statement at a time.",
        "Cicada compresses each statement with a dictionary built from real interfaces, and packs it into frames of up to a hundred and twenty bytes.",
        "Each frame becomes a G G wave chirp.",
        "Sound is slow. About nine bytes a second. So every byte matters.",
        "The first screen goes out in five hundred and sixteen bytes. The same screen as compressed Jason takes seven hundred and thirty five.",
        "And when the screen changes, Cicada sends only what changed.",
    ]),
    ("demo", 0.8, [
        "Here it is, running on the live app.",
        "The laptop console on the left. The phone on the right, with no network at all.",
    ]),
    ("first", 0.6, [
        "The volunteer asks for a registration form.",
        "The model answers in seconds, and the chirps begin.",
        "The header appears first. The form follows the moment its last piece lands.",
        "About a minute later, the whole form is there, built from six hundred bytes of sound.",
    ]),
    ("register", 0.6, [
        "Typing costs nothing on the air. The form lives on the phone.",
        "When the volunteer taps Register, the phone chirps back a few bytes.",
        "The laptop runs the tool, registers household H, zero zero four two, and answers.",
        "Registered. Three relief packs.",
    ]),
    ("patch", 0.6, [
        "Then the laptop sends a follow up: the nearest aid point, as a table under the form.",
        "The details the volunteer typed are still there. Nothing reloaded. Only the change travelled.",
    ]),
    ("recover", 0.6, [
        "Sound gets lost. Someone talks. A hand covers the microphone.",
        "Here, one statement is dropped on purpose.",
        "The phone keeps what it has, notices the gap, and asks for just the missing card.",
        "One short request, one resend, and the new field for children under five appears.",
    ]),
    ("proof", 0.8, [
        "Every frame is checked. Lost frames are asked for again. A tap runs exactly once, even when it is heard twice.",
        "In simulated rooms, the first screen arrived complete in ten out of ten runs at one meter.",
        "And in simulation, the link recovered fully in over ninety nine percent of runs, with thirty percent of its frames lost.",
        "The phone app installs once, then works entirely offline.",
    ]),
    ("close", 1.0, [
        "No internet. No data plan. Just sound.",
        "Cicada. Interfaces that arrive by sound.",
    ]),
]

GAP = 0.32  # silence between sentences inside a scene


def main() -> None:
    models, out = Path(sys.argv[1]), Path(sys.argv[2])
    (out / "voice").mkdir(parents=True, exist_ok=True)
    k = Kokoro(str(models / "kokoro-v1.0.onnx"), str(models / "voices-v1.0.bin"))
    scenes = []
    for sid, lead, lines in SCENES:
        sentences = []
        for i, text in enumerate(lines):
            samples, sr = k.create(text, voice="af_heart", speed=0.97, lang="en-us")
            samples = np.asarray(samples, dtype=np.float32)
            # Trim the model's leading and trailing near-silence so pauses are ours.
            idx = np.where(np.abs(samples) > 0.004)[0]
            a = max(0, idx[0] - int(0.03 * sr)) if len(idx) else 0
            b = min(len(samples), idx[-1] + int(0.08 * sr)) if len(idx) else len(samples)
            samples = samples[a:b]
            path = out / "voice" / f"{sid}-{i}.wav"
            sf.write(path, samples, sr)
            sentences.append({"text": text, "file": str(path), "dur": round(len(samples) / sr, 3)})
            print(f"{sid}-{i} {len(samples)/sr:5.2f}s  {text}")
        scenes.append({"id": sid, "lead": lead, "gap": GAP, "sentences": sentences})
    (out / "narration.json").write_text(json.dumps({"sr": 24000, "scenes": scenes}, indent=1))
    total = sum(s["dur"] for sc in scenes for s in sc["sentences"])
    print(f"speech {total:.1f}s")


if __name__ == "__main__":
    main()
