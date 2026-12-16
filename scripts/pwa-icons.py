"""Draws the phone app's icons (apps/receiver/public): the Cicada mark, a dot and three sound
arcs in the signal cyan on the dark background (SPEC §15 visual identity). Run once:
python3 scripts/pwa-icons.py. Needs Pillow."""
from pathlib import Path

from PIL import Image, ImageDraw

BG = (9, 11, 16)  # --bg #090b10
SIGNAL = (0, 229, 255)  # --signal #00e5ff
OUT = Path(__file__).resolve().parent.parent / "apps" / "receiver" / "public"


def mark(size: int, padding: float) -> Image.Image:
    s = 4 * size  # draw large, then downsample for smooth edges
    img = Image.new("RGB", (s, s), BG)
    d = ImageDraw.Draw(img)
    inner = s * (1 - 2 * padding)
    cx, cy = s * padding + inner * 0.30, s / 2
    r = inner * 0.07
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=SIGNAL)
    width = max(4, int(inner * 0.055))
    for i in range(1, 4):
        R = inner * (0.13 + 0.17 * i)
        d.arc((cx - R, cy - R, cx + R, cy + R), start=-45, end=45, fill=SIGNAL, width=width)
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    mark(192, 0.12).save(OUT / "icon-192.png", optimize=True)
    mark(512, 0.12).save(OUT / "icon-512.png", optimize=True)
    # Maskable: the launcher may crop to a circle, so keep the mark in the middle 80%.
    mark(512, 0.22).save(OUT / "icon-maskable-512.png", optimize=True)
    mark(180, 0.12).save(OUT / "apple-touch-icon.png", optimize=True)
    print("wrote", ", ".join(sorted(p.name for p in OUT.glob("*.png"))))


if __name__ == "__main__":
    main()
