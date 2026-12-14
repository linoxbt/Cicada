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


def main() -> None:
    out = Path(sys.argv[1])
    nar = json.loads((out / "narration.json").read_text())
    t = 0.0
    scenes = []
    for sc in nar["scenes"]:
        pre, post = HOLD[sc["id"]]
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
    cues = {"fps": 30, "total": round(t, 3), "scenes": scenes}
    (out / "cues.json").write_text(json.dumps(cues, indent=1))
    for s in scenes:
        print(f"{s['id']:9s} {s['start']:7.2f} → {s['end']:7.2f}  ({s['end']-s['start']:5.1f}s)")
    print(f"total {t:.1f}s")


if __name__ == "__main__":
    main()
