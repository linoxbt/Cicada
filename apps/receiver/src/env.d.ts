import type { AudioConfig } from "@cicada/transport-audio/config";

declare global {
  /** The build's audio settings (vite.config.ts). */
  const __CICADA_AUDIO__: AudioConfig;
}
