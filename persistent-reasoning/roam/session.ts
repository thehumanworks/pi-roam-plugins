// Persist with the session, not in a process timer. A generation task changes at each
// tool boundary; LiveRun.first remains the same across tools, steering and retries.
import { type Context, invalid } from "@earendil-works/pi-roam/v1";
import { defineDoc, LiveDoc, type Harness, type ConversationId } from "@earendil-works/pi-roam/v1/worker";
import { persistentPlugin } from "../plugin.ts";
import { turnDeadline } from "../core/budget.ts";

export type Mode = {
  provider: string; conversation: number; first: number; deadline: number; issue: string;
};
export const empty = (): Mode => ({ provider: "", conversation: 0, first: 0, deadline: 0, issue: "" });

export const ModeDoc = defineDoc<Mode>({
  kind: persistentPlugin.id("mode"), scope: "session", version: 2,
  // v1 kept a second "running" flag. Its async run-end hook could be lost
  // at shutdown. Keep the durable anchor, not that redundant indicator.
  migrate({ provider, conversation, first, deadline, issue }, from) {
    if (from !== 1 || typeof provider !== "string" || typeof conversation !== "number" ||
        typeof first !== "number" || typeof deadline !== "number" || typeof issue !== "string") {
      throw new Error("Invalid Persistent session state.");
    }
    return { provider, conversation, first, deadline, issue };
  },
  initial: empty, checkpointWhen: () => true,
});

export async function setMode(h: Harness, conversation: ConversationId, provider: string, ctx: Context) {
  await h.commit(async tx => {
    if (!await tx.conversation(conversation)) throw invalid("args", "No such conversation.");
    const live = await tx.doc(LiveDoc, conversation);
    if (live.run) throw invalid("args", "Stop the current turn before changing Persistent.");
    const mode = await tx.doc(ModeDoc);
    Object.assign(mode, empty(), provider ? { provider, conversation } : {});
  }, ctx);
}

export async function begin(
  h: Harness, conversation: ConversationId, expectedProvider: string, now: number, ctx: Context,
) {
  return h.commit(async tx => {
    const live = await tx.doc(LiveDoc, conversation);
    const first = live.run?.first;
    const mode = await tx.doc(ModeDoc);
    if (!mode.provider || mode.provider !== expectedProvider || mode.conversation !== conversation || !first) {
      throw new Error("No active persistent turn.");
    }
    mode.deadline = turnDeadline(mode, first, now);
    mode.first = first;
    mode.issue = "";
    return mode.deadline;
  }, ctx);
}
