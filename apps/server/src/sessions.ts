// Per-session conversation state (SPEC §8 "Turn handling" step 1): message history and the
// current merged program. In memory: a demo server restarts clean.
//
// A18, many phones: the console's own conversation is the room. Each phone that taps
// something gets its own conversation, forked from the room the first time, so one phone's
// registration does not land on every screen. A turn in the room (the laptop's prompt, which
// goes to every phone) is copied into every fork, so the phones keep seeing the same form.

import { mergeStatements } from "@openuidev/lang-core";
import type { ChatMessage } from "./model";

export interface Session {
  history: ChatMessage[];
  /** The current merged program; empty before the first turn. */
  program: string;
  /** True while a turn is streaming, so a second request for the same session is refused. */
  busy: boolean;
  /** A18: the room this conversation was forked from, and the forks of this one. */
  parent: string | null;
  forks: Set<string>;
}

/** Turns of history sent to the model: enough for follow-ups, small enough for a fast prompt. */
export const HISTORY_TURNS = 6;
/** Conversations kept in memory; past this, the least recently used idle ones are forgotten. */
export const MAX_SESSIONS = 1000;

export class Sessions {
  private map = new Map<string, Session>();
  constructor(private readonly max = MAX_SESSIONS) {}

  get(id: string): Session {
    let s = this.map.get(id);
    if (s) {
      // Most recently used last, so the oldest is first in line to be forgotten.
      this.map.delete(id);
      this.map.set(id, s);
      return s;
    }
    this.map.set(id, (s = { history: [], program: "", busy: false, parent: null, forks: new Set() }));
    this.evict();
    return s;
  }

  get size(): number {
    return this.map.size;
  }

  private evict(): void {
    for (const [id, s] of this.map) {
      if (this.map.size <= this.max) return;
      if (!s.busy) this.reset(id);
    }
  }

  /**
   * A18: a phone's own conversation. The first time, it starts as a copy of the room's (its
   * history and program); after that it is just that conversation.
   */
  fork(id: string, from: string): Session {
    const existing = this.map.get(id);
    if (existing) return existing;
    const room = this.get(from);
    const s: Session = { history: [...room.history], program: room.program, busy: false, parent: from, forks: new Set() };
    this.map.set(id, s);
    room.forks.add(id);
    this.evict();
    return s;
  }

  /**
   * A18: a room turn reaches every phone, so every fork takes it too: the same merge on its
   * own program, and the same pair in its history.
   */
  propagate(id: string, user: string, program: string, mode: "full" | "patch"): void {
    for (const f of this.get(id).forks) {
      const s = this.map.get(f);
      if (!s) continue;
      s.program = mode === "patch" && s.program.trim() !== "" ? mergeStatements(s.program, program) : program;
      recordTurn(s, user, program);
    }
  }

  /** Forgets a conversation and every fork of it. */
  reset(id: string): void {
    const s = this.map.get(id);
    if (!s) return;
    this.map.delete(id);
    for (const f of s.forks) this.reset(f);
    if (s.parent) this.map.get(s.parent)?.forks.delete(id);
  }
}

/** Appends a user/assistant pair and trims history to the last HISTORY_TURNS turns. */
export function recordTurn(s: Session, user: string, assistant: string): void {
  s.history.push({ role: "user", content: user }, { role: "assistant", content: assistant });
  if (s.history.length > HISTORY_TURNS * 2) s.history.splice(0, s.history.length - HISTORY_TURNS * 2);
}
