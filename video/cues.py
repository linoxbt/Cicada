"""Cue sheet: one timeline for the picture and the sound.

Reads <out>/narration.json, writes <out>/cues.json with each scene's start and end and each
sentence's start and end, in seconds from the first frame.
Usage: python video/cues.py <out dir>
"""
import json
import sys
from pathlib import Path

# Seconds of picture before the first sentence and after the last one, per scene.
HOLD = {
    "open": (3.2, 1.6),
    "problem": (0.4, 0.7),
    "idea": (0.3, 0.9),
    "how": (0.3, 1.2),
    "demo": (0.4, 0.2),
    "first": (0.2, 1.6),
    "register": (0.2, 1.0),
    "patch": (0.2, 1.0),
    "recover": (0.2, 1.4),
    "proof": (0.3, 1.0),
    "close": (0.6, 5.5),
}

# The short cut: the same shape, tighter. The open still leaves the first chirp alone in the
# dark, and the end card still holds after the last word.
HOLD_SHORT = {
    "open": (2.0, 0.9),
    "problem": (0.3, 0.4),
    "idea": (0.3, 0.5),
    "how": (0.3, 0.8),
    "demo": (0.3, 0.2),
    "first": (0.2, 0.8),
    "register": (0.2, 0.6),
    "patch": (0.2, 0.5),
    "recover": (0.2, 0.8),
    "proof": (0.3, 0.5),
    "close": (0.5, 2.5),
}


def main() -> None:
    out = Path(sys.argv[1])
    nar = json.loads((out / "narration.json").read_text())
    cut = nar.get("cut", "full")
    hold = HOLD_SHORT if cut == "short" else HOLD
    t = 0.0
    scenes = []
    for sc in nar["scenes"]:
        pre, post = hold[sc["id"]]
        start = t
        t += pre
        sentences = []
        for i, s in enumerate(sc["sentences"]):
            if i:
                t += sc["gap"]
            sentences.append({"text": s["text"], "file": s["file"], "start": round(t, 3), "end": round(t + s["dur"], 3)})
            t += s["dur"]
        t += post
        scenes.append({"id": sc["id"], "start": round(start, 3), "end": round(t, 3), "sentences": sentences})
    cues = {"fps": 30, "cut": cut, "total": round(t, 3), "scenes": scenes}
    (out / "cues.json").write_text(json.dumps(cues, indent=1))
    for s in scenes:
        print(f"{s['id']:9s} {s['start']:7.2f} → {s['end']:7.2f}  ({s['end']-s['start']:5.1f}s)")
    print(f"total {t:.1f}s")


if __name__ == "__main__":
    main()
