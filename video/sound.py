"""Sound design and final mix for the Cicada demo film.

Reads the cue sheet (video/out/cues.json), the sound events the page used for the picture
(video/out/events.json), the narration clips (video/out/voice/*.wav) and the real Cicada
chirps (video/out/sfx/chirp-*.wav). Writes video/out/mix.wav: 48 kHz stereo, loudness
normalised to -14 LUFS with a -1 dBTP ceiling.

Everything that is not the voice or a chirp is synthesised here: the effects (one function
per name used in scenes/events.js) and a music bed in D minor at 100 BPM that follows the
film's sections. Run with the video venv: python video/sound.py
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy import signal

SR = 48_000
ROOT = Path(__file__).resolve().parent
OUT = ROOT / os.environ.get("VIDEO_OUT", "out")
F32 = np.float32


# ---------------------------------------------------------------- helpers


def secs(n: float) -> int:
    return int(round(n * SR))


def tvec(dur: float) -> np.ndarray:
    return np.arange(secs(dur), dtype=F32) / SR


def db(x: float) -> float:
    return float(10 ** (x / 20))


def norm(x: np.ndarray, peak: float = 0.9) -> np.ndarray:
    m = float(np.max(np.abs(x))) or 1.0
    return (x * (peak / m)).astype(F32)


def env_adsr(n: int, a: float, d: float, s: float, r: float, hold: float | None = None) -> np.ndarray:
    """Linear attack, exponential decay to sustain, exponential release at the end."""
    t = np.arange(n, dtype=F32) / SR
    e = np.where(t < a, t / max(a, 1e-4), s + (1 - s) * np.exp(-(t - a) / max(d, 1e-4)))
    if hold is not None:
        rel = np.clip((t - hold) / max(r, 1e-4), 0, None)
        e = e * np.exp(-rel * 5)
    return e.astype(F32)


def decay(n: int, tau: float, attack: float = 0.002) -> np.ndarray:
    t = np.arange(n, dtype=F32) / SR
    return (np.minimum(t / attack, 1) * np.exp(-t / tau)).astype(F32)


def sweep(f0: float, f1: float, dur: float, curve: str = "exp") -> np.ndarray:
    """Phase of a frequency sweep, in radians."""
    n = secs(dur)
    k = np.linspace(0, 1, n, dtype=np.float64)
    f = f0 * (f1 / f0) ** k if curve == "exp" else f0 + (f1 - f0) * k
    return (2 * np.pi * np.cumsum(f) / SR).astype(F32)


def bp(x: np.ndarray, lo: float, hi: float, order: int = 2) -> np.ndarray:
    sos = signal.butter(order, [lo, hi], btype="band", fs=SR, output="sos")
    return signal.sosfilt(sos, x).astype(F32)


def lp(x: np.ndarray, fc: float, order: int = 2) -> np.ndarray:
    sos = signal.butter(order, fc, btype="low", fs=SR, output="sos")
    return signal.sosfilt(sos, x, axis=-1).astype(F32)


def hp(x: np.ndarray, fc: float, order: int = 2) -> np.ndarray:
    sos = signal.butter(order, fc, btype="high", fs=SR, output="sos")
    return signal.sosfilt(sos, x, axis=-1).astype(F32)


def sweep_filter(x: np.ndarray, f0: float, f1: float, q: float = 2.0, blocks: int = 64) -> np.ndarray:
    """Band-pass whose centre moves from f0 to f1, done in short overlapping blocks."""
    n = len(x)
    out = np.zeros(n, F32)
    edges = np.linspace(0, n, blocks + 1).astype(int)
    win_len = int(np.max(np.diff(edges)) * 2)
    for i in range(blocks):
        c = f0 * (f1 / f0) ** (i / max(blocks - 1, 1))
        lo, hi = c / (1 + 1 / q), min(c * (1 + 1 / q), SR / 2 - 100)
        a, b = max(0, edges[i] - win_len // 4), min(n, edges[i + 1] + win_len // 4)
        seg = bp(x[a:b], lo, hi)
        w = np.hanning(b - a).astype(F32)
        out[a:b] += seg * w
    return out


def pan2(x: np.ndarray, p: float) -> np.ndarray:
    """Equal-power pan, p in [-1, 1]. Returns shape (2, n)."""
    th = (p + 1) * np.pi / 4
    return np.stack([x * np.cos(th), x * np.sin(th)]).astype(F32)


def rng(seed: int) -> np.random.Generator:
    return np.random.default_rng(seed)


def noise(dur: float, seed: int) -> np.ndarray:
    return rng(seed).standard_normal(secs(dur)).astype(F32)


def mtof(m: float) -> float:
    return 440.0 * 2 ** ((m - 69) / 12)


# ---------------------------------------------------------------- effects

def fx_sub(seed: int) -> np.ndarray:
    d = 2.2
    ph = sweep(62, 34, d)
    x = np.sin(ph) * decay(secs(d), 0.75, 0.01)
    click = lp(noise(0.02, seed), 2000) * decay(secs(0.02), 0.004)
    x[: len(click)] += click * 0.3
    return norm(x)


def fx_whoosh(seed: int) -> np.ndarray:
    d = 1.0
    n = noise(d, seed)
    x = sweep_filter(n, 250, 5200, q=1.6)
    t = np.linspace(0, 1, len(x), dtype=F32)
    e = np.sin(np.pi * t) ** 2 * (1 - 0.35 * t)
    return norm(x * e)


def fx_pop(seed: int) -> np.ndarray:
    d = 0.16
    r = rng(seed)
    f0 = 700 + r.uniform(-40, 60)
    ph = sweep(f0, f0 * 1.7, d)
    x = np.sin(ph) * decay(secs(d), 0.035, 0.001)
    x += 0.25 * np.sin(2 * ph) * decay(secs(d), 0.02, 0.001)
    return norm(x, 0.8)


def fx_strike(seed: int, soft: bool = False) -> np.ndarray:
    d = 1.6
    n = secs(d)
    body = np.sin(sweep(140, 48, d)) * decay(n, 0.42 if not soft else 0.3, 0.002)
    tr = lp(noise(d, seed), 3500 if not soft else 1600) * decay(n, 0.05, 0.0005)
    ring = np.sin(2 * np.pi * 220 * tvec(d)) * decay(n, 0.25) * 0.08
    x = body + 0.55 * tr + ring
    return norm(lp(x, 6000) if not soft else lp(x, 2500), 0.9 if not soft else 0.7)


def fx_riser(seed: int) -> np.ndarray:
    d = 1.3
    n = secs(d)
    t = np.linspace(0, 1, n, dtype=F32)
    nz = sweep_filter(noise(d, seed), 400, 7000, q=2.5)
    tone = np.zeros(n, F32)
    for det in (-0.006, 0, 0.007):
        ph = sweep(180 * (1 + det), 1450 * (1 + det), d)
        tone += signal.sawtooth(ph).astype(F32) * 0.25
    tone = lp(tone, 3500)
    e = t**2.4
    x = (0.7 * nz + 0.5 * tone) * e
    x[-secs(0.012):] *= np.linspace(1, 0, secs(0.012), dtype=F32)
    return norm(x)


def fx_impact(seed: int, soft: bool = False) -> np.ndarray:
    d = 3.6
    n = secs(d)
    boom = np.sin(sweep(95, 30, 1.2)) * decay(secs(1.2), 0.55, 0.002)
    x = np.zeros(n, F32)
    x[: len(boom)] += boom
    hit = lp(noise(d, seed), 5000 if not soft else 1800) * decay(n, 0.09, 0.0005)
    tail = lp(noise(d, seed + 1), 900) * decay(n, 1.1, 0.03) * 0.35
    # a low chord under the hit: D2, A2, D3
    for m, a in ((38, 0.5), (45, 0.3), (50, 0.2)):
        x += a * np.sin(2 * np.pi * mtof(m) * tvec(d)) * decay(n, 1.3, 0.01) * 0.6
    x += hit * 0.7 + tail
    return norm(x, 0.95 if not soft else 0.7)


def fx_shimmer(seed: int) -> np.ndarray:
    d = 3.2
    n = secs(d)
    r = rng(seed)
    x = np.zeros(n, F32)
    scale = [74, 77, 79, 81, 84, 86, 89, 91, 93, 96]  # D minor pentatonic, high
    for i in range(16):
        m = scale[r.integers(len(scale))]
        st = secs(r.uniform(0, 1.4))
        dd = n - st
        f = mtof(m)
        tone = np.sin(2 * np.pi * f * np.arange(dd, dtype=F32) / SR + r.uniform(0, 6))
        tone += 0.3 * np.sin(2 * np.pi * f * 2.01 * np.arange(dd, dtype=F32) / SR)
        x[st:] += tone * decay(dd, r.uniform(0.4, 1.1), 0.004) * r.uniform(0.3, 1)
    return norm(x, 0.8)


def fx_powerdown(seed: int) -> np.ndarray:
    d = 1.4
    n = secs(d)
    ph = sweep(900, 45, d)
    x = signal.sawtooth(ph).astype(F32) * 0.6 + np.sin(ph) * 0.6
    x = lp(x, 2200)
    t = np.linspace(0, 1, n, dtype=F32)
    e = (1 - t) ** 1.6 * np.minimum(t / 0.02, 1)
    x += lp(noise(d, seed), 600) * e * 0.25
    return norm(x * e)


def fx_error(seed: int) -> np.ndarray:
    d = 0.6
    x = np.zeros(secs(d), F32)
    for st, m in ((0.0, 81), (0.18, 77)):
        dd = 0.16
        sq = signal.square(2 * np.pi * mtof(m) * tvec(dd)).astype(F32)
        sq = lp(sq, 2800) * env_adsr(secs(dd), 0.004, 0.08, 0.5, 0.03, hold=0.12)
        a = secs(st)
        x[a : a + len(sq)] += sq
    return norm(x, 0.7)


def fx_blip(seed: int) -> np.ndarray:
    d = 0.09
    x = np.sin(2 * np.pi * 1560 * tvec(d)) * decay(secs(d), 0.025, 0.001)
    return norm(x, 0.7)


def fx_draw(seed: int) -> np.ndarray:
    d = 1.1
    nz = bp(noise(d, seed), 1800, 7000)
    t = np.linspace(0, 1, len(nz), dtype=F32)
    grain = 0.6 + 0.4 * np.abs(np.sin(2 * np.pi * 23 * t))
    e = np.abs(np.sin(np.pi * t)) ** 1.2
    return norm(nz * e * grain, 0.6)


def fx_type(seed: int) -> np.ndarray:
    r = rng(seed)
    d = 0.06
    n = secs(d)
    click = hp(noise(d, seed), 2500) * decay(n, 0.004 + r.uniform(0, 0.003), 0.0003)
    thump = np.sin(2 * np.pi * r.uniform(180, 260) * tvec(d)) * decay(n, 0.012, 0.0008)
    return norm(click * 0.8 + thump * 0.5, 0.75 * r.uniform(0.7, 1.0))


def fx_compress(seed: int) -> np.ndarray:
    d = 0.6
    n = secs(d)
    nz = sweep_filter(noise(d, seed), 4500, 300, q=3)
    tone = np.sin(sweep(1800, 220, d)) * 0.4
    t = np.linspace(0, 1, n, dtype=F32)
    e = np.minimum(t / 0.05, 1) * (1 - t) ** 0.7
    x = (nz + tone) * e
    snap = np.sin(2 * np.pi * 1200 * tvec(0.05)) * decay(secs(0.05), 0.01)
    x[-secs(0.05):] += snap * 0.7
    return norm(x)


def fx_tick(seed: int) -> np.ndarray:
    d = 0.04
    x = hp(noise(d, seed), 3000) * decay(secs(d), 0.004, 0.0002)
    x += np.sin(2 * np.pi * 3200 * tvec(d)) * decay(secs(d), 0.006) * 0.5
    return norm(x, 0.6)


def fx_bar(seed: int) -> np.ndarray:
    d = 0.7
    ph = sweep(330, 660, d)
    x = (np.sin(ph) + 0.2 * np.sin(2 * ph)) * env_adsr(secs(d), 0.03, 0.4, 0.4, 0.15, hold=0.5)
    return norm(x, 0.6)


def fx_success(seed: int) -> np.ndarray:
    d = 1.6
    n = secs(d)
    x = np.zeros(n, F32)
    for st, m in ((0.0, 86), (0.11, 93)):  # D6 then A6
        a = secs(st)
        dd = n - a
        tt = np.arange(dd, dtype=F32) / SR
        f = mtof(m)
        bell = np.sin(2 * np.pi * f * tt) + 0.35 * np.sin(2 * np.pi * f * 2.76 * tt) * decay(dd, 0.12)
        bell += 0.2 * np.sin(2 * np.pi * f * 5.4 * tt) * decay(dd, 0.05)
        x[a:] += bell * decay(dd, 0.45, 0.002)
    return norm(x, 0.7)


def fx_click(seed: int) -> np.ndarray:
    d = 0.08
    x = np.zeros(secs(d), F32)
    for st, a in ((0.0, 1.0), (0.028, 0.6)):
        c = bp(noise(0.02, seed + int(st * 1000)), 1500, 6000) * decay(secs(0.02), 0.003, 0.0002)
        i = secs(st)
        x[i : i + len(c)] += c * a
    return norm(x, 0.7)


def fx_tap(seed: int) -> np.ndarray:
    d = 0.2
    n = secs(d)
    thump = np.sin(sweep(260, 120, d)) * decay(n, 0.03, 0.001)
    click = hp(noise(d, seed), 2000) * decay(n, 0.004, 0.0002)
    return norm(thump + 0.5 * click, 0.75)


def fx_swell(seed: int) -> np.ndarray:
    d = 2.0
    n = secs(d)
    t = np.linspace(0, 1, n, dtype=F32)
    x = np.zeros(n, F32)
    for m in (50, 57, 62, 65):  # D3 A3 D4 F4
        x += signal.sawtooth(2 * np.pi * mtof(m) * tvec(d) + seed).astype(F32) * 0.2
    x = lp(x, 1400) + lp(noise(d, seed), 3000) * 0.25
    e = t**2
    x = x * e
    x[-secs(0.05):] *= np.linspace(1, 0, secs(0.05), dtype=F32)
    return norm(x, 0.8)


def fx_glitch(seed: int) -> np.ndarray:
    r = rng(seed)
    d = 0.55
    x = np.zeros(secs(d), F32)
    pos = 0
    while pos < len(x) - secs(0.02):
        ln = secs(r.uniform(0.012, 0.05))
        kind = r.integers(3)
        tt = np.arange(ln, dtype=F32) / SR
        if kind == 0:
            seg = signal.square(2 * np.pi * r.uniform(200, 1800) * tt).astype(F32) * 0.5
        elif kind == 1:
            seg = r.standard_normal(ln).astype(F32) * 0.6
        else:
            seg = np.zeros(ln, F32)
        x[pos : pos + ln] += seg[: len(x) - pos]
        pos += ln
    return norm(lp(x, 7000), 0.6)


FX = {
    "sub": fx_sub,
    "whoosh": fx_whoosh,
    "pop": fx_pop,
    "strike": fx_strike,
    "strike-soft": lambda s: fx_strike(s, soft=True),
    "riser": fx_riser,
    "impact": fx_impact,
    "impact-soft": lambda s: fx_impact(s, soft=True),
    "shimmer": fx_shimmer,
    "powerdown": fx_powerdown,
    "error": fx_error,
    "blip": fx_blip,
    "draw": fx_draw,
    "type": fx_type,
    "compress": fx_compress,
    "tick": fx_tick,
    "bar": fx_bar,
    "success": fx_success,
    "click": fx_click,
    "tap": fx_tap,
    "swell": fx_swell,
    "glitch": fx_glitch,
}

# The riser and swell lead into a moment, so the events give their *start*. Everything
# else is placed at its onset as well; nothing needs pre-roll.


# ---------------------------------------------------------------- music

BEAT = 0.6  # 100 BPM
STEP = BEAT / 4
BAR = BEAT * 4

# Chords as MIDI notes (pad voicing) with a bass root.
CH = {
    "Dm9": ([50, 57, 60, 64, 65], 38),
    "Dm": ([50, 57, 62, 65, 69], 38),
    "Bbmaj7": ([46, 53, 57, 62, 65], 34),
    "Gm": ([43, 50, 58, 62, 67], 43),
    "Asus": ([45, 52, 57, 62, 64], 45),
    "A": ([45, 52, 57, 61, 64], 45),
    "F": ([41, 53, 57, 60, 65], 41),
    "Fadd9": ([41, 48, 57, 60, 65, 67], 41),
    "C": ([48, 55, 60, 64, 67], 36),
    "Bb": ([46, 53, 58, 62, 65], 34),
}


def pad_note(f: float, dur: float, rel: float, bright: float, seed: int) -> np.ndarray:
    """Three detuned additive voices, soft attack. Returns (2, n)."""
    r = rng(seed)
    n = secs(dur + rel)
    t = np.arange(n, dtype=F32) / SR
    out = np.zeros((2, n), F32)
    for v, (cents, p) in enumerate(((-7, -0.6), (0, 0.0), (8, 0.6))):
        fv = f * 2 ** (cents / 1200)
        x = np.zeros(n, F32)
        for k in range(1, 9):
            if fv * k > 9000:
                break
            x += (bright ** (k - 1) / k) * np.sin(2 * np.pi * fv * k * t + r.uniform(0, 6.28)).astype(F32)
        out += pan2(x, p * 0.7)
    a = min(1.2, dur * 0.4)
    e = np.minimum(t / a, 1)
    e = e * np.where(t > dur, np.exp(-(t - dur) / (rel / 3)), 1)
    return (out * e / 3).astype(F32)


def pluck(f: float, dur: float, seed: int, tone: float = 0.5) -> np.ndarray:
    n = secs(dur)
    t = np.arange(n, dtype=F32) / SR
    x = np.sin(2 * np.pi * f * t) + tone * 0.5 * np.sin(4 * np.pi * f * t) * np.exp(-t / 0.05)
    x += tone * 0.25 * np.sin(6 * np.pi * f * t) * np.exp(-t / 0.03)
    return (x * decay(n, 0.16, 0.002)).astype(F32)


def kick(seed: int) -> np.ndarray:
    d = 0.5
    n = secs(d)
    t = np.arange(n, dtype=np.float64) / SR
    f = 44 + 106 * np.exp(-t / 0.035)  # 150 Hz falling to 44 Hz
    x = np.sin(2 * np.pi * np.cumsum(f) / SR).astype(F32) * decay(n, 0.16, 0.001)
    x[: secs(0.004)] += hp(noise(0.004, seed), 1500) * 0.4
    return norm(x, 0.9)


def snare(seed: int) -> np.ndarray:
    d = 0.35
    n = secs(d)
    body = np.sin(sweep(240, 170, d)) * decay(n, 0.05, 0.001)
    nz = bp(noise(d, seed), 1200, 9000) * decay(n, 0.09, 0.001)
    return norm(0.5 * body + nz, 0.8)


def hat(seed: int, open_: bool = False) -> np.ndarray:
    d = 0.25 if open_ else 0.06
    x = hp(noise(d, seed), 7000) * decay(secs(d), 0.08 if open_ else 0.014, 0.0005)
    return norm(x, 0.5)


def place(buf: np.ndarray, x: np.ndarray, t: float, gain: float = 1.0, pan: float = 0.0) -> None:
    """Add a mono (n,) or stereo (2, n) clip into a stereo buffer at time t."""
    i = secs(t)
    if i >= buf.shape[1]:
        return
    if x.ndim == 1:
        x = pan2(x, pan)
    j = min(buf.shape[1], i + x.shape[1])
    if i < 0:
        x = x[:, -i:]
        i = 0
    buf[:, i:j] += np.nan_to_num(x[:, : j - i]) * gain


def automation(points: list[tuple[float, float]], n: int) -> np.ndarray:
    ts = np.array([p[0] for p in points])
    vs = np.array([p[1] for p in points])
    return np.interp(np.arange(n) / SR, ts, vs).astype(F32)


def build_music(cues: dict, n: int) -> tuple[np.ndarray, np.ndarray]:
    """Returns (music stereo, kick trigger times) for side-chain."""
    sc = {s["id"]: s for s in cues["scenes"]}
    pads = np.zeros((2, n), F32)
    bass = np.zeros((2, n), F32)
    arp = np.zeros((2, n), F32)
    drums = np.zeros((2, n), F32)
    kicks: list[float] = []

    def chords(t0: float, t1: float, prog: list[str], length: float, bright: float, gain: float, seed: int) -> None:
        t = t0
        i = 0
        while t < t1 - 0.5:
            d = min(length, t1 - t)
            name = prog[i % len(prog)]
            notes, _ = CH[name]
            for j, m in enumerate(notes):
                place(pads, pad_note(mtof(m), d, 2.4, bright, seed + i * 17 + j), t, gain / len(notes) ** 0.5)
            t += length
            i += 1

    open_, prob, idea, how = sc["open"], sc["problem"], sc["idea"], sc["how"]
    patch, rec, proof, close = sc["patch"], sc["recover"], sc["proof"], sc["close"]

    # Sections. Chord lists start on each section's own downbeat.
    chords(0.2, open_["end"] - 1.6, ["Dm9"], 20, 0.32, 0.22, 1)
    chords(open_["end"] - 1.6, prob["start"] + 0.2, ["Bbmaj7"], 4, 0.45, 0.3, 2)
    chords(prob["start"] + 0.2, prob["end"], ["Dm", "Bb", "Gm", "Asus"], BAR * 2, 0.3, 0.24, 3)
    chords(idea["start"], idea["end"], ["Dm", "Bb", "F", "C"], BAR * 2, 0.42, 0.26, 4)
    groove0 = how["start"]
    chords(groove0, rec["start"], ["Dm", "Bb", "F", "C"], BAR * 2, 0.45, 0.24, 5)
    chords(rec["start"], proof["start"], ["Bb", "Gm", "Bb", "A"], BAR * 2, 0.3, 0.3, 6)
    chords(proof["start"], close["start"], ["Dm", "Bb", "F", "C"], BAR * 2, 0.52, 0.26, 7)
    L = close["sentences"][1]["start"] - 0.05
    chords(close["start"], L - 1.4, ["Bb"], 10, 0.5, 0.3, 8)
    chords(L - 1.4, L, ["C"], 10, 0.55, 0.32, 9)
    chords(L, cues["total"], ["Fadd9"], 30, 0.55, 0.4, 10)

    def prog_at(t: float, t0: float, prog: list[str]) -> str:
        return prog[int((t - t0) // (BAR * 2)) % len(prog)]

    # Bass: eighth-note pulse on the root, in the groove sections.
    def bassline(t0: float, t1: float, prog: list[str], gain: float) -> None:
        t = t0
        k = 0
        while t < t1 - 0.05:
            root = CH[prog_at(t, t0, prog)][1]
            ln = STEP * 1.8
            nn = secs(ln)
            tt = np.arange(nn, dtype=F32) / SR
            f = mtof(root)
            x = np.sin(2 * np.pi * f * tt) + 0.25 * np.sin(4 * np.pi * f * tt)
            x *= env_adsr(nn, 0.006, 0.12, 0.6, 0.05, hold=ln - 0.06)
            acc = 1.0 if k % 2 == 0 else 0.7
            place(bass, x.astype(F32), t, gain * acc)
            t += STEP * 2
            k += 1

    # Arp: sixteenths over the chord tones, two octaves up.
    def arpeggio(t0: float, t1: float, prog: list[str], gain: float, seed: int, every: int = 1) -> None:
        pat = [0, 2, 1, 3, 2, 4, 3, 1]
        t = t0
        k = 0
        while t < t1 - 0.05:
            notes = CH[prog_at(t, t0, prog)][0]
            if k % every == 0:
                m = notes[1:][pat[k % len(pat)] % (len(notes) - 1)] + 12
                p = 0.45 if (k // 2) % 2 else -0.45
                vel = 0.75 + 0.25 * ((k % 4) == 0)
                place(arp, pluck(mtof(m), 0.6, seed + k, 0.6), t, gain * vel, p)
            t += STEP
            k += 1

    def beat(t0: float, t1: float, gain: float, full: bool, seed: int) -> None:
        k = 0
        t = t0
        kk, sn = kick(seed), snare(seed)
        while t < t1 - 0.05:
            s = k % 16
            if s in (0, 8) or (full and s == 10 and (k // 16) % 2 == 1):
                place(drums, kk, t, gain * 0.9)
                kicks.append(t)
            if s in (4, 12):
                place(drums, sn, t, gain * (0.42 if full else 0.25), 0.05)
            if s % 2 == 0:
                place(drums, hat(seed + k), t, gain * (0.35 if s % 4 == 2 else 0.18), 0.25)
            elif full:
                place(drums, hat(seed + k), t, gain * 0.1, -0.2)
            if full and s == 14 and (k // 16) % 4 == 3:
                place(drums, hat(seed + k, True), t, gain * 0.22, -0.3)
            t += STEP
            k += 1

    groove = ["Dm", "Bb", "F", "C"]
    arpeggio(idea["start"] + BAR, idea["end"], groove, 0.10, 100, every=2)
    bassline(groove0, rec["start"], groove, 0.32)
    arpeggio(groove0, rec["start"], groove, 0.12, 200)
    beat(groove0 + BAR * 2, rec["start"] - 0.05, 0.55, False, 300)
    # Recovery breakdown: a slow heartbeat kick only.
    t = rec["start"] + BAR
    while t < proof["start"] - BAR:
        place(drums, kick(400), t, 0.35)
        kicks.append(t)
        t += BEAT * 2
    bassline(proof["start"], close["start"], groove, 0.36)
    arpeggio(proof["start"], close["start"], groove, 0.13, 500)
    beat(proof["start"], close["start"] - 0.05, 0.62, True, 600)

    # Tape delay on the arp (dotted eighth, ping-pong).
    dly = secs(STEP * 3)
    wet = np.zeros_like(arp)
    fb = 0.38
    src = lp(arp, 4500)
    for i in range(1, 6):
        g = fb**i
        ch = i % 2
        wet[ch, dly * i :] += src[1 - ch, : n - dly * i] * g
        wet[1 - ch, dly * i :] += src[ch, : n - dly * i] * g * 0.3
    arp = arp + wet * 0.6

    # Pad filter: darker in open/problem/recover.
    pads = lp(pads, 5000)
    music = pads + bass + arp + drums

    # Section levels.
    lvl = automation(
        [
            (0, 0.0), (0.6, 0.8), (open_["end"] - 2, 0.85), (prob["start"], 0.75),
            (prob["end"], 0.8), (idea["end"], 0.95), (how["start"], 1.0),
            (rec["start"], 1.0), (rec["start"] + 1, 0.8), (proof["start"], 1.0),
            (close["start"], 1.0), (cues["total"] - 3.5, 0.9), (cues["total"], 0.0),
        ],
        n,
    )
    return music * lvl, np.array(kicks)


# ---------------------------------------------------------------- mix

def reverb_ir(dur: float, rt60: float, seed: int) -> np.ndarray:
    n = secs(dur)
    t = np.arange(n, dtype=F32) / SR
    r = rng(seed)
    ir = r.standard_normal((2, n)).astype(F32) * np.exp(-6.91 * t / rt60)
    ir = lp(ir, 6500)
    ir[:, : secs(0.018)] = 0
    ir /= np.sqrt(np.sum(ir**2, axis=1, keepdims=True))
    return ir


def convolve(x: np.ndarray, ir: np.ndarray) -> np.ndarray:
    out = np.stack([signal.fftconvolve(x[c], ir[c])[: x.shape[1]] for c in range(2)])
    return out.astype(F32)


def envelope(x: np.ndarray, attack: float, release: float) -> np.ndarray:
    """Peak follower on |x| (mono)."""
    a = np.exp(-1 / (attack * SR))
    r = np.exp(-1 / (release * SR))
    # Fast approximation: block max then one-pole smoothing at block rate.
    blk = 240
    m = np.abs(x[: len(x) // blk * blk]).reshape(-1, blk).max(axis=1)
    ab, rb = a**blk, r**blk
    e = np.zeros_like(m)
    v = 0.0
    for i, s in enumerate(m):
        v = s + (v - s) * (ab if s > v else rb)
        e[i] = v
    e = np.repeat(e, blk)
    return np.pad(e, (0, len(x) - len(e)), mode="edge").astype(F32)


def limiter(x: np.ndarray, ceiling: float, look: float = 0.005, release: float = 0.12) -> np.ndarray:
    from scipy.ndimage import minimum_filter1d, uniform_filter1d

    peak = np.max(np.abs(x), axis=0)
    g = np.minimum(1.0, ceiling / np.maximum(peak, 1e-9))
    w = secs(look) * 2 + 1
    g = minimum_filter1d(g, w)
    g = uniform_filter1d(g, secs(look))
    # release smoothing at block rate
    blk = 64
    gb = g[: len(g) // blk * blk].reshape(-1, blk).min(axis=1)
    rb = np.exp(-blk / (release * SR))
    v = 1.0
    out = np.empty_like(gb)
    for i, s in enumerate(gb):
        v = s if s < v else s + (v - s) * rb
        out[i] = v
    g2 = np.repeat(out, blk)
    g2 = np.pad(g2, (0, len(g) - len(g2)), constant_values=1.0)
    g = np.minimum(g, g2)
    return (x * g).astype(F32)


def load_mono(path: Path) -> np.ndarray:
    x, sr = sf.read(path, dtype="float32", always_2d=True)
    x = x.mean(axis=1)
    if sr != SR:
        from math import gcd

        g = gcd(SR, sr)
        x = signal.resample_poly(x, SR // g, sr // g).astype(F32)
    return x


def rms_db(x: np.ndarray) -> float:
    return 20 * np.log10(np.sqrt(np.mean(x**2)) + 1e-12)


def main() -> None:
    cues = json.loads((OUT / "cues.json").read_text())
    events = json.loads((OUT / "events.json").read_text())
    total = cues["total"]
    n = secs(total)

    # Voice: each sentence levelled to the same RMS, then a high-pass and a little presence.
    voice = np.zeros(n, F32)
    for sc in cues["scenes"]:
        for s in sc["sentences"]:
            x = load_mono(OUT / "voice" / Path(s["file"]).name)
            x = hp(x, 75)
            x = x * db(-20 - rms_db(x))
            i = secs(s["start"])
            j = min(n, i + len(x))
            voice[i:j] += x[: j - i]
    # Presence shelf: +2.5 dB around 3–6 kHz, gentle de-mud at 250 Hz.
    voice = voice + 0.33 * bp(voice, 2800, 6500) - 0.15 * bp(voice, 180, 380)
    voice_st = pan2(voice, 0)

    # Effects and chirps.
    sfx = np.zeros((2, n), F32)
    chirps = np.zeros((2, n), F32)
    cache: dict[str, np.ndarray] = {}
    for k, e in enumerate(events):
        name, kind = e["name"], e["kind"]
        if kind == "chirp":
            if name not in cache:
                c = load_mono(OUT / "sfx" / f"chirp-{name}.wav")
                cache[name] = norm(c, 0.9)
            x = cache[name]
            place(chirps, x, e["t"], db(e["gain"]), e.get("pan", 0) * 0.6)
        else:
            fn = FX.get(name)
            if fn is None:
                print(f"warning: no sound for effect {name!r}", file=sys.stderr)
                continue
            seed = 1000 + k if name in ("type", "pop", "tick") else 1000 + hash(name) % 997
            x = fn(seed)
            place(sfx, x, e["t"], db(e["gain"]), e.get("pan", 0))
    # Chirps are bright: soften the very top a touch so they sit in the mix.
    chirps = lp(chirps, 9000, 1)

    music, kicks = build_music(cues, n)

    # Ducking. Voice ducks music (-8 dB) and chirps (-6 dB); kicks pump the pads lightly.
    ve = envelope(voice, 0.02, 0.35)
    vd = np.clip(ve / (np.percentile(ve[ve > 1e-4], 60) + 1e-9), 0, 1)
    music_g = 1 - (1 - db(-8)) * vd
    chirp_g = 1 - (1 - db(-6)) * vd
    pump = np.ones(n, F32)
    pl = secs(0.28)
    shape = (1 - (1 - db(-3)) * np.exp(-np.arange(pl) / (0.09 * SR))).astype(F32)
    for t in kicks:
        i = secs(t)
        j = min(n, i + pl)
        pump[i:j] = np.minimum(pump[i:j], shape[: j - i])
    music = music * music_g * pump
    chirps = chirps * chirp_g

    # Buses and levels (relative; loudness is normalised at the end).
    voice_bus = voice_st * db(0)
    sfx_bus = sfx * db(-6)
    chirp_bus = chirps * db(-7)
    music_bus = music * db(-10)

    ir = reverb_ir(3.2, 2.4, 7)
    send = sfx_bus * 0.35 + music_bus * 0.25 + chirp_bus * 0.18 + voice_bus * 0.06
    wet = convolve(send, ir) * db(-6)

    mix = voice_bus + sfx_bus + chirp_bus + music_bus + wet
    # Fades.
    fi = secs(0.03)
    mix[:, :fi] *= np.linspace(0, 1, fi, dtype=F32)
    fo = secs(2.5)
    mix[:, -fo:] *= np.linspace(1, 0, fo, dtype=F32) ** 1.5

    for nm, st in (("voice", voice_bus), ("sfx", sfx_bus), ("chirps", chirp_bus), ("music", music_bus)):
        print(f"{nm:7s} rms {rms_db(st):6.1f} dBFS  peak {20*np.log10(np.max(np.abs(st))+1e-12):6.1f} dBFS")

    if "--stems" in sys.argv:
        for nm, st in (("voice", voice_bus), ("sfx", sfx_bus), ("chirps", chirp_bus), ("music", music_bus)):
            sf.write(OUT / f"stem-{nm}.wav", st.T, SR, subtype="FLOAT")

    mix = mix / (np.max(np.abs(mix)) + 1e-9) * 0.7
    mix = limiter(mix * db(6), db(-1.5))
    pre = OUT / "mix-pre.wav"
    sf.write(pre, mix.T, SR, subtype="FLOAT")

    # Loudness: two-pass EBU R128 to -14 LUFS, -1 dBTP.
    r = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostats", "-i", str(pre), "-af",
         "loudnorm=I=-14:TP=-1.0:LRA=11:print_format=json", "-f", "null", "-"],
        capture_output=True, text=True, check=True,
    )
    j = json.loads(r.stderr[r.stderr.rindex("{"):])
    af = (
        f"loudnorm=I=-14:TP=-1.0:LRA=11:measured_I={j['input_i']}:measured_TP={j['input_tp']}:"
        f"measured_LRA={j['input_lra']}:measured_thresh={j['input_thresh']}:offset={j['target_offset']}:linear=true"
    )
    subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(pre), "-af", af,
         "-ar", str(SR), "-c:a", "pcm_s24le", str(OUT / "mix.wav")],
        check=True,
    )
    print(f"wrote {OUT / 'mix.wav'} ({total:.2f} s); measured in {j['input_i']} LUFS")


if __name__ == "__main__":
    main()
