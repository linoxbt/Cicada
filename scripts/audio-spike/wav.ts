// Minimal 16-bit PCM mono WAV writer. Used to feed the spike page a fake microphone in the
// browser test, and handy for recording reference sweeps to play from any speaker.

export function encodeWav16(samples: Float32Array, sampleRate: number): Uint8Array {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) throw new RangeError(`bad sample rate ${sampleRate}`);
  const dataBytes = samples.length * 2;
  const out = new Uint8Array(44 + dataBytes);
  const v = new DataView(out.buffer);
  const ascii = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  ascii(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  ascii(36, "data");
  v.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] as number));
    v.setInt16(44 + i * 2, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true);
  }
  return out;
}

/** Concatenates clips with `gapMs` of silence between them and `padMs` at both ends. */
export function sequence(clips: readonly Float32Array[], sampleRate: number, gapMs: number, padMs: number): Float32Array {
  const gap = Math.round((gapMs / 1000) * sampleRate);
  const pad = Math.round((padMs / 1000) * sampleRate);
  const total = pad * 2 + clips.reduce((n, c) => n + c.length, 0) + gap * Math.max(0, clips.length - 1);
  const out = new Float32Array(total);
  let at = pad;
  clips.forEach((c, i) => {
    out.set(c, at);
    at += c.length + (i < clips.length - 1 ? gap : 0);
  });
  return out;
}
