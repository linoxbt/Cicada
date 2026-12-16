// Replay mode (SPEC §8): DEMO_REPLAY=1 streams recorded programs from corpus/replay at a
// realistic token rate instead of calling the model. It is a ChatStreamer, so the turn code
// path (cleaning, merging, history) is exactly the one the model uses.

import { readFileSync } from "node:fs";
import type { ChatChunk, ChatRequest, ChatStreamer } from "./model";

export interface ReplayTurn {
  file: string;
  mode: "full" | "patch";
  keywords: string[];
}

export interface ReplayManifest {
  source: string;
  turns: ReplayTurn[];
}

export const REPLAY_DIR = new URL("../../../corpus/replay/", import.meta.url);

export interface ReplayOptions {
  /** Milliseconds between chunks; about 4 characters (one token) per chunk. 0 for tests. */
  chunkMs?: number;
  dir?: URL;
}

/** Must match patchContext() in turn.ts. */
export const USER_TURN_MARKER = "\n\nUser turn:\n";

export class Replay {
  readonly manifest: ReplayManifest;
  private texts = new Map<string, string>();
  private readonly chunkMs: number;

  constructor(opts: ReplayOptions = {}) {
    const dir = opts.dir ?? REPLAY_DIR;
    this.manifest = JSON.parse(readFileSync(new URL("replay.json", dir), "utf8")) as ReplayManifest;
    for (const t of this.manifest.turns) this.texts.set(t.file, readFileSync(new URL(t.file, dir), "utf8"));
    this.chunkMs = opts.chunkMs ?? 25;
  }

  /** The recording for a turn: by mode, then by the first keyword found in the turn text. */
  pick(mode: "full" | "patch", turnText: string): ReplayTurn {
    const text = turnText.toLowerCase();
    const candidates = this.manifest.turns.filter((t) => t.mode === mode);
    const pick = candidates.find((t) => t.keywords.some((k) => text.includes(k.toLowerCase()))) ?? candidates[0];
    if (!pick) throw new Error(`corpus/replay has no ${mode} turn`);
    return pick;
  }

  /** A streamer that answers each request with the recording picked for it. */
  streamer(): ChatStreamer {
    const self = this;
    return async function* (req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatChunk> {
      // Patch turns carry the phone's program before the user's words; match on the words only.
      const content = req.messages.at(-1)?.content ?? "";
      const marker = content.lastIndexOf(USER_TURN_MARKER);
      const last = marker >= 0 ? content.slice(marker + USER_TURN_MARKER.length) : content;
      const mode = req.mode === "patch" ? "patch" : "full";
      const text = self.texts.get(self.pick(mode, last).file)!;
      let out = 0;
      for (let i = 0; i < text.length; i += 4) {
        if (signal.aborted) throw signal.reason ?? new Error("aborted");
        if (self.chunkMs > 0) await new Promise((r) => setTimeout(r, self.chunkMs));
        out++;
        yield { text: text.slice(i, i + 4) };
      }
      yield { text: "", usage: { promptTokens: 0, completionTokens: out } };
    };
  }
}
