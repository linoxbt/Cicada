// The conditions the over-the-air procedure asks for (docs/BENCHMARKS.md §3), shared by the
// Gate A sweep (run.ts) and the Gate C link simulation (gate-c.ts).

import { DRY_ROOM, LIVE_ROOM, TYPICAL_DEVICES, WEAK_DEVICES, type Scenario } from "./channel";

/** The runs the over-the-air procedure asks for (§3 steps 8–9), with labels as the page writes them. */
export const SCENARIOS: Scenario[] = [
  { id: "1m-quiet", distance: "1m", room: "quiet", distanceM: 1, noise: "quiet", devices: TYPICAL_DEVICES, captureRate: 48_000 },
  { id: "0.5m-quiet", distance: "0.5m", room: "quiet", distanceM: 0.5, noise: "quiet", devices: TYPICAL_DEVICES, captureRate: 48_000 },
  { id: "2m-quiet", distance: "2m", room: "quiet", distanceM: 2, noise: "quiet", devices: TYPICAL_DEVICES, captureRate: 48_000 },
  { id: "1m-talk", distance: "1m", room: "talk", distanceM: 1, noise: "talk", devices: TYPICAL_DEVICES, captureRate: 48_000 },
  { id: "1m-weak", distance: "1m", room: "weak devices", distanceM: 1, noise: "quiet", devices: WEAK_DEVICES, captureRate: 48_000 },
  { id: "1m-44k", distance: "1m", room: "44.1 kHz phone", distanceM: 1, noise: "quiet", devices: TYPICAL_DEVICES, captureRate: 44_100 },
  { id: "1m-dry", distance: "1m", room: "dry room", distanceM: 1, noise: "quiet", devices: TYPICAL_DEVICES, captureRate: 48_000, acoustics: DRY_ROOM },
  { id: "1m-live", distance: "1m", room: "live room", distanceM: 1, noise: "quiet", devices: TYPICAL_DEVICES, captureRate: 48_000, acoustics: LIVE_ROOM },
];
