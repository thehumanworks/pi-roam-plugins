import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerClock } from "../../cli/clock.ts";
import type { Session } from "../../cli/strategy.ts";
import { CURRENT_TIME, SLEEP } from "../../cli/tools.ts";
import { astraRequest } from "./request.ts";

/** The signed-in strategy has no classifier, server history or background job. */
export function codex(pi: ExtensionAPI, session: Session) {
  registerClock(pi, session.now, ctx => {
    const turn = session.admit(ctx);
    const signal = session.signal();
    if (turn?.route === "codex" && signal) return { deadline: turn.deadline, signal };
  });
  return { tools: [CURRENT_TIME, SLEEP], request: astraRequest };
}
