import { writeFixture } from "./fixture";

export default async function globalSetup(): Promise<void> {
  const { path, frames, seconds } = await writeFixture();
  console.log(`fake mic: ${frames} frames, ${seconds.toFixed(1)} s → ${path}`);
}
