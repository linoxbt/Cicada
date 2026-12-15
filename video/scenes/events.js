// The sound events of the video, computed from the cue sheet. The page uses them to light up
// the "on air" visuals; the mixer (video/sound.py) plays exactly these. One list, so picture
// and sound cannot drift apart.

/** Helpers over the cue sheet. */
export function timeline(cues) {
  const scene = (id) => {
    const s = cues.scenes.find((x) => x.id === id);
    if (!s) throw new Error(`no scene ${id}`);
    return s;
  };
  /** Absolute time of sentence `i` of scene `id`, plus `dt` (negative: before it). */
  const S = (id, i, dt = 0) => scene(id).sentences[i].start + dt;
  const E = (id, i, dt = 0) => scene(id).sentences[i].end + dt;
  /** Length of sentence `i` of scene `id`. */
  const D = (id, i) => scene(id).sentences[i].end - scene(id).sentences[i].start;
  const short = cues.cut === "short";
  /** Spacing for `n` beats inside sentence `i`, never wider than `max` (the full cut's spacing). */
  const step = (id, i, n, max, lead = 0.3) => Math.min(max, (D(id, i) - lead) / n);
  /** When the frame diagram lands in "how": 4 s into sentence 1, or earlier if it is short. */
  const frameAt = () => S("how", 1, Math.min(4.0, D("how", 1) - 1.4));
  /** When each byte bar fills in "how" sentence 4, placed on the spoken numbers. */
  const barsAt = () => (short ? [1.2, 4.2, 5.0] : [1.0, 4.4, 5.6]).map((x) => S("how", 4, x));
  return { scene, S, E, D, short, step, frameAt, barsAt };
}

/**
 * Sound events. kind "chirp": a real Cicada chirp (name: ack, hello, s, action, m, l).
 * kind "sfx": a designed sound (video/sound.py). gain in dB, pan -1..1.
 */
export function buildEvents(cues) {
  const { scene, S, E, short, step, frameAt, barsAt } = timeline(cues);
  const ev = [];
  const add = (t, kind, name, gain = 0, pan = 0) => ev.push({ t: Math.round(t * 1000) / 1000, kind, name, gain, pan });

  // OPEN: one real chirp in the dark, then the interface, then the strikes, then the logo.
  const open = scene("open");
  add(open.start + 0.25, "sfx", "sub", -10);
  add(open.start + 0.45, "chirp", "m", -3);
  add(S("open", 1, -0.25), "sfx", "whoosh", -8, 0.2);
  const s2 = scene("open").sentences[2];
  for (const f of [0.04, 0.36, 0.64]) add(s2.start + (s2.end - s2.start) * f, "sfx", "pop", -9);
  const s3 = scene("open").sentences[3];
  for (const [k, f] of [[0, 0.02], [1, 0.36], [2, 0.7]]) add(s3.start + (s3.end - s3.start) * f, "sfx", "strike", -7, (k - 1) * 0.5);
  add(S("open", 4, -1.3), "sfx", "riser", -9);
  add(S("open", 4, -0.05), "sfx", "impact", -3);
  add(S("open", 4, 0.0), "sfx", "shimmer", -12);

  // PROBLEM: towers fall silent, the phone fails, one laptop keeps a link.
  add(scene("problem").start - 0.35, "sfx", "whoosh", -9, -0.3);
  add(S("problem", 0, 1.6), "sfx", "powerdown", -9, 0.4);
  add(S("problem", 1, 0.4), "sfx", "error", -12, 0.35);
  add(S("problem", 2, 0.2), "sfx", "blip", -11, -0.4);
  add(S("problem", 3, 0.1), "sfx", "sub", -12);

  // IDEA: the first sound across the room.
  add(scene("idea").start - 0.35, "sfx", "whoosh", -9, 0.3);
  add(S("idea", 0, 0.5), "sfx", "draw", -14);
  for (let i = 0; i < 6; i++) add(S("idea", 1, 0.3 + i * step("idea", 1, 6, 0.55)), "sfx", "type", -16, -0.5);
  add(S("idea", 2, 0.6), "chirp", "l", -6, -0.35);
  add(S("idea", 3, 0.4), "sfx", "pop", -12, 0.5);
  add(S("idea", 3, 1.3), "sfx", "pop", -12, 0.5);
  add(S("idea", 3, 2.2), "sfx", "pop", -12, 0.5);

  // HOW: the pipeline.
  add(scene("how").start - 0.35, "sfx", "whoosh", -8);
  for (let i = 0; i < 12; i++) add(S("how", 0, 0.4 + i * step("how", 0, 12, 0.5, 0.6)), "sfx", "type", -18);
  add(S("how", 1, 0.3), "sfx", "compress", -10);
  for (let i = 0; i < 5; i++) add(frameAt() + 0.2 + i * (short ? 0.3 : 0.45), "sfx", "tick", -13);
  add(S("how", 2, 0.15), "chirp", "m", -7);
  add(S("how", 3, 0.0), "sfx", "sub", -10);
  add(S("how", 4, 0.3), "sfx", "riser", -15);
  add(barsAt()[0], "sfx", "bar", -11, -0.3);
  add(barsAt()[1], "sfx", "bar", -11, 0.3);
  add(S("how", 5, 0.4), "sfx", "bar", -11, -0.3);
  add(S("how", 5, 1.2), "sfx", "bar", -11, 0.3);
  add(E("how", 5, 0.5), "sfx", "success", -12);

  // DEMO: the split screen arrives.
  add(scene("demo").start - 0.4, "sfx", "riser", -12);
  add(scene("demo").start + 0.05, "sfx", "impact", -8);

  // FIRST: the prompt, the model, then the first screen over the air (a time-lapse of chirps).
  const first = scene("first");
  for (let i = 0; i < 7; i++) add(first.start + 0.2 + i * 0.32, "sfx", "type", -16, -0.4);
  add(S("first", 0, 2.4), "sfx", "click", -9, -0.4);
  const chirpsFirst = ["hello", "s", "m", "l", "m", "s", "m", "l"];
  let t = S("first", 1, 1.4);
  for (const name of chirpsFirst) {
    // The short cut has less room: stop before the chirps run into the next scene.
    if (short && t > E("first", 3, -1.0)) break;
    add(t, "chirp", name, -15, -0.25);
    t += { hello: 1.25, s: 1.05, m: 1.45, l: 1.7 }[name];
  }
  add(E("first", 3, 0.2), "sfx", "success", -11, 0.4);

  // REGISTER: typing on the phone, the tap, the phone's chirp, the laptop's answer.
  for (let i = 0; i < 9; i++) add(scene("register").start + 0.4 + i * 0.27, "sfx", "type", -17, 0.45);
  const tap = S("register", 1, 2.2);
  add(tap, "sfx", "tap", -6, 0.45);
  add(tap + 0.25, "chirp", "action", -9, 0.4);
  add(S("register", 2, 1.4), "chirp", "s", -11, -0.35);
  add(S("register", 3, 0.0), "sfx", "success", -8, 0.4);

  // PATCH: the clinic table arrives.
  add(S("patch", 0, 0.6), "chirp", "m", -12, -0.3);
  add(S("patch", 0, 3.5), "sfx", "pop", -9, 0.4);
  add(S("patch", 1, 0.4), "sfx", "tick", -12, 0.4);

  // RECOVER: a card is lost, the phone asks, the card comes back.
  add(S("recover", 0, 0.0), "sfx", "swell", -14);
  add(S("recover", 1, 0.3), "chirp", "s", -12, -0.3);
  add(S("recover", 1, 1.3), "sfx", "glitch", -6, 0.1);
  add(S("recover", 2, 2.3), "chirp", "ack", -9, 0.4);
  add(S("recover", 3, 1.0), "chirp", "s", -10, -0.3);
  add(S("recover", 3, 2.8), "sfx", "success", -8, 0.4);

  // PROOF: four cards.
  add(scene("proof").start - 0.35, "sfx", "whoosh", -9);
  for (let i = 0; i < 4; i++) add(S("proof", i, 0.1), "sfx", "impact-soft", -11, (i - 1.5) * 0.3);

  // CLOSE: three words, then the mark.
  for (let i = 0; i < 3; i++) add(S("close", 0, [0.0, 0.85, 1.7][i]), "sfx", "strike-soft", -10);
  add(S("close", 1, -0.9), "sfx", "riser", -10);
  add(S("close", 1, -0.05), "sfx", "impact", -4);
  add(S("close", 1, 0.0), "sfx", "shimmer", -11);
  add(E("close", 1, 1.4), "chirp", "hello", -14);

  return ev.sort((a, b) => a.t - b.t);
}
