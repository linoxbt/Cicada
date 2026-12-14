// One Gate D trial in the simulated room (PHASES Phase 6, docs/DEMO.md): the demo script as
// sound, both ways, with the production link engines, AudioTransport and the server's real
// tools. Gate C sends one screen; this runs the whole conversation:
//
//   1. the laptop sends the first screen (full message);
//   2. the phone taps Register: register_household as RPC_CALL, answered with RPC_RESULT;
//   3. the phone sends the ACTION that @ToAssistant makes, and the laptop answers with the
//      clinic table (a patch);
//   4. the patch's Query runs list_clinics over the air;
//   5. the laptop sends the children-under-five patch while the phone's microphone is covered
//      for fCh, the dropout of the demo's 1:50 moment (A10); NACK brings it back.
//
// The phone side does what OpenUI's Renderer does for those taps (Action([@Run(reg),
// @ToAssistant(...)]) runs the mutation, then sends the message), with the same payload code as
// the receiver app. The model's own time is not part of this: the laptop answers at once.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { TOOL_NAMES, READ_ONLY_TOOLS, trimToolResult } from "@cicada/library/tools";
import { ReceiverLink, ReceiverProgram, SenderLink, actionPayload, applyMessage, phoneToolProvider } from "@cicada/link";
import { TEST_IDENTITY, seeded, statementsOf } from "@cicada/link/harness";
import { CallCache } from "@cicada/protocol";
import { VirtualClock } from "@cicada/transport";
import { AudioTransport } from "@cicada/transport-audio";
import { SharedAir } from "@cicada/transport-audio/air";
import { type AudioConfig, DEFAULT_AUDIO_CONFIG } from "@cicada/transport-audio/config";
import { protocolId } from "@cicada/transport-audio/protocols";
import type { GgwaveModule } from "ggwave";
import { runTool, type ToolCallResult } from "../../apps/server/src/tools";
import { DemoStore } from "../../apps/server/src/store";
import type { Scenario } from "./channel";
import { FINGER_GAIN, FIRST_SCREEN, signalRmsOf } from "./gate-c";
import { roomAir } from "./room-air";

const root = resolve(import.meta.dirname, "../..");
const replay = (file: string) => statementsOf(readFileSync(resolve(root, "corpus/replay", file), "utf8"));
export const CLINICS_PATCH = replay("clinics-patch.oui");
export const CHILDREN_PATCH = replay("children-patch.oui");
/** The statement the demo loses by covering the phone's microphone (A10). */
export const COVERED = "fCh";

/** What the volunteer types before tapping Register (the demo's 0:50 step). */
const FORM = { $nm: "Amina Bello", $ph: "08031234567", $sz: "5", $nd: "water" };
const DEFAULTS = { $nm: "", $ph: "", $sz: "1", $nd: "food" };

export interface StepTimes {
  /** Seconds each step took on the air, from its first sound to the answer it waited for. */
  firstScreen: number | null;
  register: number | null;
  action: number | null;
  clinics: number | null;
  query: number | null;
  children: number | null;
}

export interface DemoResult {
  scenarioId: string;
  seed: number;
  /** Every step finished, and the phone's screen is exactly the three messages merged. */
  complete: boolean;
  exact: boolean;
  /** The step that did not finish, if any. */
  failedAt: keyof StepTimes | null;
  steps: StepTimes;
  /** Seconds from the first send to the children patch completing. */
  totalS: number | null;
  /** Households the server recorded (must be 1), and tool executions (retries included). */
  registrations: number;
  toolRuns: number;
  /** The covered statement missed its first transmission, and NACK rounds of that patch. */
  coveredLost: boolean;
  childrenNackRounds: number;
  /** NACK rounds over the whole demo. */
  nackRounds: number;
  /** Bytes each side put on the air. */
  laptopBytes: number;
  phoneBytes: number;
  /** The rows list_clinics brought back for "water". */
  clinicRows: number;
  simulatedS: number;
}

export interface DemoOptions {
  scenario: Scenario;
  label?: string;
  seed: number;
  config?: AudioConfig;
  /** Simulated seconds each step may take before the trial gives up. */
  stepLimitS?: number;
  /** Receives one line per frame and link event, for debugging a trial. */
  trace?: (line: string) => void;
}

export async function runDemo(gg: GgwaveModule, opts: DemoOptions): Promise<DemoResult> {
  const { scenario, seed } = opts;
  const config = opts.config ?? DEFAULT_AUDIO_CONFIG;
  const stepLimit = (opts.stepLimitS ?? 300) * 1000;
  const clock = new VirtualClock();
  const air = new SharedAir({ clock, ...roomAir({ scenario, signalRms: signalRmsOf(gg, config), seed }) });
  const laptopAudio = new AudioTransport({ io: air.device("laptop", 48_000), config, clock, ggwave: gg });
  const phoneAudio = new AudioTransport({ io: air.device("phone", scenario.captureRate), config, clock, ggwave: gg });
  const random = seeded(seed);
  const sender = new SenderLink({ transport: laptopAudio, hello: { ...TEST_IDENTITY, protocolId: protocolId(config.protocol) }, clock, random });
  const receiver = new ReceiverLink({ transport: phoneAudio, identity: TEST_IDENTITY, address: 1, nonce: new Uint8Array([1, 2, 3, 4]), clock, random });

  // The laptop's side of the return path, as the console does it: the server's tools behind
  // the call-key cache, results trimmed before they go back.
  const store = new DemoStore();
  const calls = new CallCache<ToolCallResult>();
  let toolRuns = 0;
  sender.events.on("rpcCall", (e) => {
    void calls
      .run(e.key, async () => {
        toolRuns++;
        return runTool(e.name, e.args, store);
      })
      .then((r) => sender.sendRpcResult(e.peer, e.msgId, e.callId, r.ok ? { ok: true, d: trimToolResult(e.name, r.result) } : { ok: false, e: r.error.message }));
  });
  let actionAt: number | null = null;
  sender.events.on("action", () => (actionAt ??= clock.now()));

  // The microphone covered for every transmission of fCh's first pass.
  let covering = false;
  let coveredTx = 0;
  let coveredSeq: number | null = null;
  // Each message's statements in send order: seq follows the send order, and the phone applies by seq.
  const sendOrder = new Map<number, Map<number, string>>();
  sender.events.on("statementSending", (e) => {
    const order = sendOrder.get(e.msgId) ?? new Map<number, string>();
    order.set(e.seq, e.name);
    sendOrder.set(e.msgId, order);
    covering = e.name === COVERED && coveredTx === 0;
    if (covering) coveredSeq = e.seq; // seq follows the send order, not the order in the file
  });
  sender.events.on("statementSent", () => (covering = false));
  air.onTransmission = (tx) => {
    if (covering && tx.from === "laptop") {
      coveredTx++;
      air.cover("phone", tx.startMs, tx.endMs, FINGER_GAIN);
    }
  };

  // The phone: its program, and completions by message.
  const program = new ReceiverProgram();
  const completed = new Map<number, { missing: number[] | null; rounds: number }>();
  const firstPassSeqs = new Map<number, Set<number>>();
  let nackRounds = 0;
  receiver.events.on("statement", (e) => program.statement(e.msgId, e.seq, e.text, e.patch));
  receiver.events.on("complete", (e) => {
    program.complete(e.msgId);
    completed.set(e.msgId, { missing: e.missing, rounds: e.rounds });
    nackRounds += e.rounds;
  });
  receiver.events.on("nack", (e) => {
    const s = firstPassSeqs.get(e.msgId) ?? new Set<number>();
    for (const m of e.missing) s.add(m);
    firstPassSeqs.set(e.msgId, s);
  });
  const tools = phoneToolProvider(receiver, TOOL_NAMES, { readOnly: READ_ONLY_TOOLS, clock });

  const trace = opts.trace;
  if (trace) {
    const t = () => (clock.now() / 1000).toFixed(2).padStart(7);
    const fr = (f: { type: number; msgId: number; seq: number }) => `type ${f.type} msg ${f.msgId} seq ${f.seq}`;
    sender.events.on("frame", (e) => trace(`${t()} laptop ${e.direction} ${fr(e.frame)} ${e.bytes} B`));
    receiver.events.on("frame", (e) => trace(`${t()} phone  ${e.direction} ${fr(e.frame)} ${e.bytes} B`));
    sender.events.on("rejected", (e) => trace(`${t()} laptop rejected ${e.bytes} B`));
    receiver.events.on("rejected", (e) => trace(`${t()} phone  rejected ${e.bytes} B`));
    receiver.events.on("session", (e) => trace(`${t()} phone  session ${e.session} reset ${e.reset}`));
    receiver.events.on("complete", (e) => trace(`${t()} phone  complete msg ${e.msgId} missing ${JSON.stringify(e.missing)}`));
    receiver.events.on("nack", (e) => trace(`${t()} phone  nack msg ${e.msgId} ${JSON.stringify(e.missing)} round ${e.round}`));
    sender.events.on("acked", (e) => trace(`${t()} laptop acked msg ${e.msgId}`));
    sender.events.on("unanswered", (e) => trace(`${t()} laptop unanswered msg ${e.msgId}`));
    sender.events.on("error", (e) => trace(`${t()} laptop error ${e.code} ${e.text}`));
    receiver.events.on("error", (e) => trace(`${t()} phone  error ${e.code} ${e.text}`));
  }

  let laptopBytes = 0;
  let phoneBytes = 0;
  sender.events.on("frame", (e) => {
    if (e.direction === "out") laptopBytes += e.bytes;
  });
  receiver.events.on("frame", (e) => {
    if (e.direction === "out") phoneBytes += e.bytes;
  });

  const steps: StepTimes = { firstScreen: null, register: null, action: null, clinics: null, query: null, children: null };
  let failedAt: keyof StepTimes | null = null;
  let clinicRows = 0;

  /** Runs the clock until `done`; records the step's time, or marks the trial failed. */
  const step = async (name: keyof StepTimes, done: () => boolean): Promise<boolean> => {
    const t = clock.now();
    await clock.runUntil(t + stepLimit, done);
    if (!done()) {
      failedAt = name;
      return false;
    }
    steps[name] = (clock.now() - t) / 1000;
    return true;
  };
  /** A message to the phone: sent, then complete on the phone and acknowledged. */
  const deliver = async (name: keyof StepTimes, stmts: typeof FIRST_SCREEN, patch: boolean): Promise<{ msgId: number } | null> => {
    let acked = false;
    const { msgId } = sender.send(stmts, { patch });
    const off = sender.events.on("acked", (e) => {
      if (e.msgId === msgId) acked = true;
    });
    const ok = await step(name, () => acked && completed.has(msgId));
    off();
    return ok ? { msgId } : null;
  };
  /** A tool call from the phone, settled (value or error). */
  const call = async (name: keyof StepTimes, tool: string, args: Record<string, unknown>): Promise<unknown> => {
    let settled: { ok: boolean; v: unknown } | null = null;
    tools[tool]!(args).then(
      (v) => (settled = { ok: true, v }),
      (e: unknown) => (settled = { ok: false, v: e }),
    );
    const ok = await step(name, () => settled !== null);
    const s = settled as { ok: boolean; v: unknown } | null;
    if (!ok || !s?.ok) {
      failedAt ??= name;
      return null;
    }
    return s.v;
  };

  let t0 = 0;
  let childrenMsg: number | null = null;
  try {
    const started = Promise.all([receiver.start(), sender.start()]);
    await clock.advance(10);
    await started;
    await clock.advance(2000); // both microphones learn the room's noise floor
    t0 = clock.now();

    run: {
      if (!(await deliver("firstScreen", FIRST_SCREEN, false))) break run;
      // 1:10 Register: @Run(reg) first; @ToAssistant only after it succeeded.
      const reg = await call("register", "register_household", { name: FORM.$nm, phone: FORM.$ph, size: FORM.$sz, need: FORM.$nd });
      if (!reg) break run;
      const sentAt = clock.now();
      void receiver
        .sendAction(actionPayload({ type: "continue_conversation", params: { context: { need: FORM.$nd } }, humanFriendlyMessage: "Registered household", formState: FORM }, DEFAULTS))
        .catch(() => {});
      if (!(await step("action", () => actionAt !== null && actionAt >= sentAt))) break run;
      // 1:25 the answer: the clinic table, whose Query then runs over the air.
      if (!(await deliver("clinics", CLINICS_PATCH, true))) break run;
      const rows = (await call("query", "list_clinics", { need: FORM.$nd })) as { rows?: unknown[] } | null;
      if (!rows) break run;
      clinicRows = rows.rows?.length ?? 0;
      // 1:50 the children-under-five patch, the microphone covered for fCh.
      const children = await deliver("children", CHILDREN_PATCH, true);
      if (children) childrenMsg = children.msgId;
    }

    const msgIds = [...sendOrder.keys()].sort((a, b) => a - b);
    const sources = [FIRST_SCREEN, CLINICS_PATCH, CHILDREN_PATCH];
    const texts = (i: number) => {
      const order = sendOrder.get(msgIds[i]!);
      if (!order) return [];
      return [...order.entries()].sort((a, b) => a[0] - b[0]).map(([, name]) => sources[i]!.find((st) => st.name === name)!.text);
    };
    const expected = applyMessage(applyMessage(applyMessage("", texts(0), false), texts(1), true), texts(2), true);
    const complete = failedAt === null && childrenMsg !== null;
    return {
      scenarioId: opts.label ?? scenario.id,
      seed,
      complete,
      exact: complete && program.base === expected && [...completed.values()].every((c) => c.missing?.length === 0),
      failedAt,
      steps,
      totalS: complete ? (clock.now() - t0) / 1000 : null,
      registrations: store.all.length,
      toolRuns,
      coveredLost: childrenMsg !== null && coveredSeq !== null && (firstPassSeqs.get(childrenMsg)?.has(coveredSeq) ?? false),
      childrenNackRounds: childrenMsg !== null ? (completed.get(childrenMsg)?.rounds ?? 0) : 0,
      nackRounds,
      laptopBytes,
      phoneBytes,
      clinicRows,
      simulatedS: clock.now() / 1000,
    };
  } finally {
    sender.stop();
    receiver.stop();
  }
}
