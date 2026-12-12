// No-air baseline: encode → decode in Node with no speaker, mic or room, so any loss here is
// ggwave's own. Prints a markdown table for docs/BENCHMARKS.md. Payloads are seeded, so runs repeat.
//   pnpm spike:bench [framesPerCell=40]

import { BAND_PROTOCOLS, PROTOCOLS, bandOf, buildFrame, parseFrame, protocolLabel, type Band } from "./core";
import { createModem, decodeWaveform, loadGgwave } from "@cicada/transport-audio/modem";

const perCell = Number(process.argv[2] ?? 40);
const SIZES = [20, 60, 100, 120, 140];
const gg = await loadGgwave();
// One receiver per band and DSS mode, each listening to its own band only, as the spike page
// and Cicada do. Four instances: exactly ggwave's limit.
const bands: Band[] = ["audible", "ultrasound"];
const modems = Object.fromEntries(
  bands.map((band) => [
    band,
    {
      off: createModem(gg, { sampleRate: 48_000, dss: false, rxProtocols: BAND_PROTOCOLS[band] }),
      on: createModem(gg, { sampleRate: 48_000, dss: true, rxProtocols: BAND_PROTOCOLS[band] }),
    },
  ]),
) as Record<Band, { off: ReturnType<typeof createModem>; on: ReturnType<typeof createModem> }>;

console.log(`| protocol | DSS | ${SIZES.map((n) => `${n} B`).join(" | ")} |`);
console.log(`|---|---|${SIZES.map(() => "---").join("|")}|`);
let wrong = 0;
for (const protocol of PROTOCOLS) {
  for (const [dssKey, modem] of Object.entries(modems[bandOf(protocol)])) {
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
    console.log(`| ${protocolLabel(protocol)} | ${dssKey} | ${cells.join(" | ")} |`);
  }
}
console.log(`\nframes per cell: ${perCell}; wrong decodes: ${wrong}`);
for (const band of bands) {
  modems[band].off.dispose();
  modems[band].on.dispose();
}
