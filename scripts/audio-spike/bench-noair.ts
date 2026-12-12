// No-air baseline: encode → decode in Node with no speaker, mic or room, so any loss here is
// ggwave's own. Prints a markdown table for docs/BENCHMARKS.md. Payloads are seeded, so runs repeat.
//   pnpm spike:bench [framesPerCell=40]

import { PROTOCOLS, buildFrame, parseFrame } from "./core";
import { createModem, decodeWaveform, loadGgwave } from "./gg";

const perCell = Number(process.argv[2] ?? 40);
const SIZES = [20, 60, 100, 120, 140];
const gg = await loadGgwave();
const modems = {
  off: createModem(gg, { sampleRate: 48_000, dss: false, rxProtocols: PROTOCOLS }),
  on: createModem(gg, { sampleRate: 48_000, dss: true, rxProtocols: PROTOCOLS }),
};

console.log(`| protocol | DSS | ${SIZES.map((n) => `${n} B`).join(" | ")} |`);
console.log(`|---|---|${SIZES.map(() => "---").join("|")}|`);
let wrong = 0;
for (const protocol of PROTOCOLS) {
  for (const [dssKey, modem] of Object.entries(modems)) {
    const cells = SIZES.map((size) => {
      let lost = 0;
      for (let index = 0; index < perCell; index++) {
        const frame = buildFrame(
          { runId: 1, settingId: size, index: index % 255, count: 255, protocol, dss: dssKey === "on", kind: "random", volume: 25, gapMs: 150 },
          size,
        );
        const got = decodeWaveform(modem, modem.encode(frame, protocol, 25));
        if (got.length === 0) lost++;
        else if (!got.some((g) => parseFrame(g).ok && g.every((b, i) => b === frame[i]))) wrong++;
      }
      return lost === 0 ? "0" : `${lost}/${perCell}`;
    });
    console.log(`| ${protocol.replace("AUDIBLE_", "")} | ${dssKey} | ${cells.join(" | ")} |`);
  }
}
console.log(`\nframes per cell: ${perCell}; wrong decodes: ${wrong}`);
modems.off.dispose();
modems.on.dispose();
