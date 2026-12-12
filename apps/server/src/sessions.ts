// Per-session conversation state (SPEC §8 "Turn handling" step 1): message history and the
// current merged program. In memory: a demo server restarts clean.

import type { ChatMessage } from "./model";

export interface Session {
  history: ChatMessage[];
  /** The current merged program; empty before the first turn. */
  program: string;
  /** True while a turn is streaming, so a second request for the same session is refused. */
  busy: boolean;
}

/** Turns of history sent to the model: enough for follow-ups, small enough for a fast prompt. */
export const HISTORY_TURNS = 6;

export class Sessions {
  private map = new Map<string, Session>();

  get(id: string): Session {
    let s = this.map.get(id);
    if (!s) this.map.set(id, (s = { history: [], program: "", busy: false }));
    return s;
  }

  reset(id: string): void {
    this.map.delete(id);
  }
}

/** Appends a user/assistant pair and trims history to the last HISTORY_TURNS turns. */
export function recordTurn(s: Session, user: string, assistant: string): void {
  s.history.push({ role: "user", content: user }, { role: "assistant", content: assistant });
  if (s.history.length > HISTORY_TURNS * 2) s.history.splice(0, s.history.length - HISTORY_TURNS * 2);
}
