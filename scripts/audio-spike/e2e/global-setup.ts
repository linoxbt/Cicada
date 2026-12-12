import { writeSoundFixture } from "../../../apps/receiver/e2e/sound-fixture";
import { writeFixture } from "./fixture";

export default async function globalSetup(): Promise<void> {
  const spike = await writeFixture();
  console.log(`fake mic (spike): ${spike.frames} frames, ${spike.seconds.toFixed(1)} s → ${spike.path}`);
  const phone = await writeSoundFixture();
  console.log(`fake mic (phone): ${phone.frames} frames, ${phone.seconds.toFixed(1)} s → ${phone.path}`);
}
