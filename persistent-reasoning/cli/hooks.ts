import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isItem } from "../core/value.ts";
import { commands, NAME, notify } from "./commands.ts";
import { limits, PI_INPUT_MARGIN } from "./limits.ts";
import { createSession } from "./session.ts";
import { projectControls } from "./tools.ts";

export function register(pi: ExtensionAPI, now: () => number) {
  const session = createSession(pi, now);
  const { local, hosted, state, pinned, clear, admit, render } = session;
  commands(pi, session);

  let releasePolicy: (() => void) | undefined;
  pi.on("session_start", (_event, ctx) => {
    clear(ctx, "disable");
    if (pi.getFlag(NAME) === true) session.set(ctx, true);
    releasePolicy?.();
    // The optional context manager retains retrieval and explicit session replacement.
    releasePolicy = pi.events.on("pi-context-management:policy", query => {
      if (!isItem(query) || query.sessionId !== ctx.sessionManager.getSessionId()) return;
      const active = state().phase === "running" || (state().phase === "ready" && query.startingUser === true);
      if (active && ctx.model && ctx.model.api !== "pi-virtual" && limits(pi.getSettings(), ctx.model)) query.sameSession = true;
    });
  });
  pi.on("session_shutdown", (_event, ctx) => {
    releasePolicy?.();
    releasePolicy = undefined;
    clear(ctx, "disable");
  });
  pi.on("session_tree", (_event, ctx) => clear(ctx, "settle"));
  pi.on("agent_settled", (event, ctx) => clear(ctx, "settle", !event.aborted));
  pi.on("input", () => local.interrupt());
  pi.on("model_select", (_event, ctx) => {
    local.interrupt();
    local.compact();
    hosted.discardCarry();
    if (state().phase === "running" && pinned()) admit(ctx);
    render(ctx);
  });

  pi.on("before_agent_start", (event, ctx) => {
    const started = session.begin(ctx, event.messageType === "user", event.systemPromptOptions);
    if (started && ctx.model && ctx.model.api !== "pi-virtual" &&
        ctx.model.contextWindow > 0 && ctx.model.contextWindow <= PI_INPUT_MARGIN) {
      notify(ctx, "Pi's 4,096-token margin can limit output to one token. Use a larger model window for persistent work.", "warning");
    }
  });
  pi.on("context_with_system", (event, ctx) => {
    const turn = admit(ctx);
    const messages = projectControls(event.messages, pi.getActiveTools(), turn?.route);
    if (turn?.route === "local") return { messages: [...(messages ?? event.messages), local.instruction(turn, ctx)] };
    if (messages) return { messages };
  });
  pi.on("cache_warming_decision", () => {
    if (pinned() || hosted.hasCarry() || state().phase === "running" || state().phase === "stopped") return { action: "stop" };
  });
  pi.on("before_provider_headers", (event, ctx) => session.headers(ctx, event.headers));
  pi.on("before_provider_request", (event, ctx) => session.request(ctx, event.payload));
  pi.on("tool_call", (_event, ctx) => {
    if (pinned() && state().phase !== "ready" && admit(ctx)?.route !== "codex") {
      return { block: true, reason: "No active signed-in Astra task." };
    }
  });
  pi.on("turn_end", local.boundary);
  pi.on("session_before_compact", (event, ctx) => {
    if (pinned()) {
      admit(ctx);
      if (state().phase === "stopped") return { cancel: true };
    }
    if (event.reason === "threshold" && hosted.justCompacted()) return { cancel: true };
    const turn = state();
    if (turn.phase === "running" && turn.route === "local") return local.atLimit(event, ctx);
  });
  pi.on("session_compact", () => { hosted.compact(); local.compact(); });
  pi.on("provider_stream_event", hosted.observe);
  pi.on("message_end", (event, ctx) => {
    local.message(event);
    hosted.finish(event, ctx);
  });
}
