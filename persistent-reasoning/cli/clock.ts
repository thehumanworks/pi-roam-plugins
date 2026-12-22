import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { MAX_SLEEP_MS, utc } from "../core/budget.ts";
import { waitUntil } from "./wait.ts";
import { CURRENT_TIME, SLEEP } from "./tools.ts";

/** Pi dispatches namespaced calls by their leaf names and replays the namespace itself. */
export function registerClock(
  pi: ExtensionAPI, now: () => number,
  active: (ctx: ExtensionContext) => { deadline: number; signal: AbortSignal } | undefined,
) {
  function clock(ctx: ExtensionContext, tool: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    ctx.signal?.throwIfAborted();
    const task = active(ctx);
    if (!task || !pi.getActiveTools().includes(tool)) throw new Error("No active Codex clock.");
    return task;
  }

  function result(current: number, prefix = "") {
    const text = `${prefix}It is ${utc(current)}.`;
    return { content: [{ type: "text" as const, text }], details: {} };
  }

  pi.registerTool({
    name: CURRENT_TIME,
    label: "Current time",
    description: "Read the current UTC time.",
    parameters: Type.Object({}, { additionalProperties: false }),
    defaultActive: false,
    exposure: "model-only",
    async execute(_id, _input, signal, _update, ctx) {
      clock(ctx, CURRENT_TIME, signal);
      return result(now());
    },
  });

  pi.registerTool({
    name: SLEEP,
    label: "Sleep",
    description: "Wait for duration_ms milliseconds (at most 12 hours), interrupted by queued input or the task deadline.",
    parameters: Type.Object({
      duration_ms: Type.Integer({ minimum: 1, maximum: MAX_SLEEP_MS }),
    }, { additionalProperties: false }),
    defaultActive: false,
    exposure: "model-only",
    async execute(_id, { duration_ms }, signal, _update, ctx) {
      const task = clock(ctx, SLEEP, signal);
      if (!Number.isInteger(duration_ms) || duration_ms < 1 || duration_ms > MAX_SLEEP_MS) {
        throw new Error(`duration_ms must be an integer from 1 to ${MAX_SLEEP_MS}.`);
      }
      const cancel = AbortSignal.any([task.signal, ...(signal ? [signal] : []), ...(ctx.signal ? [ctx.signal] : [])]);
      const requested = now() + duration_ms;
      const current = await waitUntil(task.deadline, duration_ms, cancel, () => !active(ctx) || ctx.hasPendingMessages(), now);
      cancel.throwIfAborted();
      clock(ctx, SLEEP, signal);
      return result(current, current < requested ? "Sleep interrupted. " : "Sleep complete. ");
    },
  });
}
