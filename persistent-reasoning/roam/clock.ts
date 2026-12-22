// Roam owns the wake-up. Never hold an invocation or a JS timer for a long sleep.
import { type Context, int, obj } from "@earendil-works/pi-roam/v1";
import { InboxDoc, LiveDoc, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { activeDeadline, MAX_SLEEP_MS, utc, sleepUntil, isExpired } from "../core/budget.ts";
import { ModeDoc } from "./session.ts";

export const CLOCK_DESCRIPTIONS = {
  curr_time: "Return the current time in UTC.",
  sleep: "Wait for an external event for duration_ms milliseconds. New input interrupts the wait.",
};

const answer = (text: string) => ({ output: [{ type: "text" as const, text }] });
const stopped = { ...answer("Persistent clock is inactive or expired."), isError: true };

async function cutoff(api: ToolExecutionApi, ctx: Context, approved: (id: string) => boolean) {
  const mode = await api.snapshot(ModeDoc, ctx);
  if (!mode?.provider || mode.conversation !== api.conversationId || !approved(mode.provider)) return 0;
  const live = await api.snapshot(LiveDoc, api.conversationId, ctx);
  return activeDeadline(mode, live?.run?.first);
}

export function clockTools(approved: (id: string) => boolean) {
  const base = { direct: true, scope: "main", callers: ["model"], replay: "safe" } as const;
  return [
    defineTool({
      ...base, name: "curr_time", description: CLOCK_DESCRIPTIONS.curr_time, parameters: obj({}),
      async execute(_args, api, ctx) {
        const end = await cutoff(api, ctx, approved);
        const now = api.now();
        return !isExpired(end, now) ? answer(`It is ${utc(now)}.`) : stopped;
      },
    }),
    defineTool({
      ...base, name: "sleep",
      description: CLOCK_DESCRIPTIONS.sleep,
      parameters: obj({ duration_ms: int({ min: 1, max: MAX_SLEEP_MS }) }),
      async execute({ duration_ms }, api, ctx) {
        const end = await cutoff(api, ctx, approved);
        const now = api.now();
        if (isExpired(end, now)) return stopped;
        const wake = typeof api.checkpoint === "number" ? Math.min(end, api.checkpoint) : sleepUntil(end, now, duration_ms);
        const inbox = await api.snapshot(InboxDoc, api.conversationId, ctx);
        if (inbox?.items.some(item => item.mode !== "write")) return answer("Sleep interrupted by new input.");
        if (now >= wake) return answer(`Awake. It is ${utc(now)}.`);
        // The inbox is durable. Re-check after a short park even if the worker restarted in the meantime.
        return { kind: "sleep", checkpoint: wake, until: Math.min(wake, now + 5000) };
      },
    }),
  ];
}
