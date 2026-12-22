import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Route } from "../core/routes.ts";
import type { State } from "../core/state.ts";
import { BLOCKED } from "./route.ts";

export const NAME = "persistent";
const labels: Record<Route, string> = {
  codex: "ChatGPT sign-in",
  native: "hosted · API key",
  local: "portable approximation",
};

export function notify(ctx: ExtensionContext, text: string, level: "info" | "warning" = "info") {
  if (ctx.hasUI) ctx.ui.notify(text, level);
  else console.error(`[persistent] ${text}`);
}

// Rendering must never accept a selection, pin a login or advance the turn.
export function status(state: State, candidate: Route | undefined, summary: string) {
  switch (state.phase) {
    case "off": return "off";
    case "ready": return candidate ? `${candidate} ready · ${labels[candidate]}` : `codex blocked · ${BLOCKED}`;
    case "stopped": return state.reason;
    case "running": {
      const stage = state.route === "local" && state.gate === "pending" ? "checking" : state.route;
      const progress = state.route === "local" && summary !== "idle" ? ` · summary ${summary}` : "";
      return `${stage} until ${new Date(state.deadline).toISOString()} · ${labels[state.route]}${progress}`;
    }
  }
}

export function commands(pi: ExtensionAPI, session: {
  enabled(): boolean;
  set(ctx: ExtensionContext, on: boolean): void;
  describe(ctx: ExtensionContext): string;
}) {
  pi.registerFlag(NAME, { type: "boolean", description: "Enable persistence: ChatGPT, hosted API key or portable, by model/login" });
  pi.registerCommand(NAME, {
    description: "Persistence by model/login: ChatGPT, hosted API key or portable. Use off before leaving ChatGPT.",
    async handler(args, ctx) {
      const action = args.trim().toLowerCase() || (session.enabled() ? "off" : "on");
      if (action === "on" || action === "off") session.set(ctx, action === "on");
      else if (action !== "status") {
        notify(ctx, "Usage: /persistent [on|off|status]", "warning");
        return;
      }
      notify(ctx, `Persistent reasoning · ${session.describe(ctx)}`);
    },
  });
}
