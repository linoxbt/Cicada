// Real Cicada chirps for the video: ggwave AUDIBLE_FAST, DSS on, volume 25, exactly as the
// laptop and phone play them, for frames of the sizes the demo sends.
// Usage: pnpm exec tsx video/chirps.ts <outDir>
import { writeFileSync } from "node:fs";
import { createModem, loadGgwave } from "../packages/transport-audio/src/index";

const out = process.argv[2] ?? "video/out/sfx";
const SR = 48_000;
const gg = await loadGgwave();
const modem = createModem(gg, { sampleRate: SR, dss: true, rxProtocols: ["AUDIBLE_FAST"] });

function wav(samples: Float32Array): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write("WAVE", 8);
  b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.max(-1, Math.min(1, samples[i]!)) * 32767, 44 + i * 2);
  return b;
}
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 255;
const sizes: Record<string, number> = { ack: 6, hello: 17, s: 12, action: 24, m: 49, l: 93 };
const meta: Record<string, { dur: number; env: number[] }> = {};
for (const [name, n] of Object.entries(sizes)) {
  const payload = Uint8Array.from({ length: n }, rnd);
  const w = modem.encode(payload, "AUDIBLE_FAST", 25);
  writeFileSync(`${out}/chirp-${name}.wav`, wav(w));
  // Envelope at 100 Hz for the visuals.
  const hop = SR / 100, env: number[] = [];
  for (let i = 0; i < w.length; i += hop) {
    let s = 0;
    for (let j = i; j < Math.min(w.length, i + hop); j++) s = Math.max(s, Math.abs(w[j]!));
    env.push(Math.round(s * 1000) / 1000);
  }
  meta[name] = { dur: w.length / SR, env };
  console.log(name, n, "B", (w.length / SR).toFixed(2), "s");
}
writeFileSync(`${out}/chirps.json`, JSON.stringify(meta));
modem.dispose();
