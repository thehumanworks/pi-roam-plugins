import type {
  ExtensionAPI, ExtensionContext, MessageEndEvent, TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { Session } from "../../cli/strategy.ts";
import { CHECK, CHECKPOINT, CLOCK, isControlTool } from "../../cli/tools.ts";
import type { Turn } from "../../core/state.ts";
import { checkDescription, checkParameters, checkResult, Evidence } from "./check.ts";
import { contextControl } from "./context.ts";
import { decide } from "./decision.ts";
import { MAX_WAIT_SECONDS, readClock, reminder } from "./reminder.ts";

type Local = Extract<Turn, { route: "local" }>;

/** All optional model calls and completion checks belong to portable tasks. */
export function portable(pi: ExtensionAPI, session: Session) {
  const { step, now, render, admit } = session;
  let checking: AbortController | undefined;
  let evidence: Evidence | undefined;
  const context = contextControl(pi, now, ctx => {
    if (!current()) return;
    const turn = admit(ctx);
    return turn?.route === "local" ? turn.deadline : undefined;
  });

  function current() {
    const state = session.state();
    return state.phase === "running" && state.route === "local" ? state : undefined;
  }

  pi.registerTool({
    name: CLOCK,
    label: "Persistent clock",
    description: "Read UTC and the task deadline. Optionally wait for an external result, then recheck it. Queued input interrupts the wait.",
    defaultActive: false,
    parameters: Type.Object({
      waitSeconds: Type.Optional(Type.Integer({ minimum: 0, maximum: MAX_WAIT_SECONDS })),
    }),
    async execute(_id, { waitSeconds = 0 }, signal, _update, ctx) {
      const turn = admit(ctx);
      const task = session.signal();
      if (turn?.route !== "local" || !task) throw new Error("No portable persistent task is active.");
      const cancel = AbortSignal.any([task, ...(signal ? [signal] : []), ...(ctx.signal ? [ctx.signal] : [])]);
      const details = await readClock(turn.deadline, waitSeconds, cancel, () => ctx.hasPendingMessages(), now);
      return { content: [{ type: "text", text: JSON.stringify(details) }], details };
    },
  });

  pi.registerTool({
    name: CHECK,
    label: "Persistent check",
    description: checkDescription,
    parameters: checkParameters,
    defaultActive: false,
    exposure: "model-only",
    prepareLoadout: () => {
      const turn = current();
      if (turn && turn.gate !== "open") return { hiddenDeclarations: [CHECK] };
    },
    async execute(_id, input, signal, _update, ctx) {
      signal?.throwIfAborted();
      const turn = admit(ctx);
      const task = session.signal();
      if (turn?.route !== "local" || turn.gate !== "open" || !task || ctx.hasPendingMessages()) {
        throw new Error("No check is due. Use the current evidence or finish.");
      }
      if (![input.criterion, input.evidence, input.nextCheck].every(value => value.trim())) {
        throw new Error("Specify a criterion, evidence and a concrete next check.");
      }
      const pending = step({ type: "claim" });
      if (pending.phase !== "running") throw new Error("Persistent deadline reached.");
      const controller = new AbortController();
      checking = controller;
      const cancel = AbortSignal.any([task, controller.signal, ...(signal ? [signal] : []),
        ...(ctx.signal ? [ctx.signal] : [])]);
      render(ctx);
      try {
        const advice = await decide(ctx.modelRegistry, pi.getSettings(), input, cancel, pending.deadline, now);
        cancel.throwIfAborted();
        if (session.state() !== pending || !admit(ctx) || ctx.hasPendingMessages()) {
          return checkResult({ decision: "self", usage: advice.usage });
        }
        return checkResult(advice);
      } finally {
        if (checking === controller) checking = undefined;
        if (session.state() === pending) {
          step({ type: "resolve" });
          render(ctx);
        }
      }
    },
  });

  function begin(ctx: ExtensionContext) {
    evidence = new Evidence();
    return [CLOCK, CHECK, ...(context.budget(ctx) ? [CHECKPOINT] : [])];
  }

  function instruction(turn: Local, ctx: ExtensionContext) {
    const message = reminder(turn, now());
    const hint = context.hint(ctx);
    if (hint) message.content += "\n" + hint;
    return message;
  }

  function boundary(event: TurnEndEvent, ctx: ExtensionContext) {
    if (!current()) return;
    // A batch grants at most one check. Its own siblings, receipts, errors
    // and repeated evidence cannot rearm it.
    let fresh = false;
    for (const result of event.toolResults) {
      if (result.isError || isControlTool(result.toolName) || result.toolName === "clear_context") continue;
      if (evidence?.record(result.toolName, result.content)) fresh = true;
    }
    if (fresh && !event.toolResults.some(result => result.toolName === CHECK)) step({ type: "evidence" });
    const result = context.boundary(event, ctx);
    render(ctx);
    return result;
  }

  function message({ message }: MessageEndEvent) {
    if (message.role === "user" && evidence?.record("user", message.content)) {
      checking?.abort();
      step({ type: "evidence" });
    }
  }

  function interrupt() { checking?.abort(); }
  function reset() {
    interrupt();
    checking = undefined;
    evidence = undefined;
    context.reset();
  }

  return { begin, instruction, message, boundary, reset, interrupt,
    compact: context.reset, atLimit: context.atLimit, phase: context.phase };
}
