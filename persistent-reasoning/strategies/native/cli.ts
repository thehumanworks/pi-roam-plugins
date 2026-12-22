import type { ExtensionAPI, ExtensionContext, MessageEndEvent, ProviderStreamEvent } from "@earendil-works/pi-coding-agent";
import { isAstraResponses } from "../../core/astra.ts";
import { notify } from "../../cli/commands.ts";
import { limits, serverThreshold } from "../../cli/limits.ts";
import type { Session } from "../../cli/strategy.ts";
import { NativeHistory } from "./history.ts";
import { persistentRequest } from "./responses.ts";

function scope(ctx: ExtensionContext) {
  const model = ctx.model;
  if (!model) return;
  return JSON.stringify([ctx.sessionManager.getSessionId(), model.provider, model.api, model.id, model.baseUrl]);
}

type Window = { scope: string; history: NativeHistory };

/** Only the hosted API can supply a reasoning_deadline or an encrypted server window. */
export function native(pi: ExtensionAPI, session: Session) {
  let active: Window | undefined;
  let previous: Window | undefined;
  let firstResponse = false;

  function begin(ctx: ExtensionContext) {
    const key = scope(ctx);
    if (!key) throw new Error("No active Responses model.");
    active = previous?.scope === key ? previous : { scope: key, history: new NativeHistory() };
    previous = undefined;
    firstResponse = true;
  }

  function reset(carry = false) {
    previous = carry && active?.history.seal() ? active : undefined;
    active = undefined;
  }

  function request(payload: unknown, ctx: ExtensionContext) {
    if (!active) throw new Error("No active hosted turn.");
    const body = persistentRequest(payload, serverThreshold(limits(pi.getSettings(), ctx.model)));
    return { ...body, input: active.history.prepare(body.input) };
  }

  function observe(event: ProviderStreamEvent) {
    if (active && isAstraResponses({ provider: event.provider, api: event.api, id: event.model })) {
      active.history.observe(event.data);
    }
  }

  function finish({ message }: MessageEndEvent, ctx: ExtensionContext) {
    if (!active || message.role !== "assistant" || message.provider !== "openai") return;
    const success = message.stopReason === "toolUse" || message.stopReason === "stop";
    const cutoff = active.history.finish(message.responseId, success);
    if (success && firstResponse) {
      firstResponse = false;
      if (cutoff === undefined) notify(ctx, "No reasoning_deadline in the first response. Native activation is unconfirmed.", "warning");
    }
    if (cutoff === "expired") {
      session.step({ type: "stop", reason: "expired" });
      notify(ctx, "OpenAI reported reasoning_deadline_exceeded.", "warning");
    } else if (cutoff !== undefined) {
      session.step({ type: "deadline", cutoff });
    }
    session.render(ctx);
  }

  return {
    begin, reset, request, observe, finish,
    matches: (ctx: ExtensionContext) => active?.scope === scope(ctx),
    hasCarry: () => previous !== undefined,
    discardCarry: () => { previous = undefined; },
    // Never suppress an actual overflow or a user /compact.
    justCompacted: () => active?.history.justCompacted || previous?.history.justCompacted,
    compact() { previous = undefined; active?.history.invalidate(); },
  };
}
