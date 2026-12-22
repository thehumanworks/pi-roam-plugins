import { utc } from "./budget.ts";

const guidance = [
  "<persistent_mode>",
  "Work through the user's task to completion. Verify the result against the user's success criteria before answering.",
  "If a check fails, investigate it and try a different approach. Before finishing, do any remaining useful, authorized work that would materially improve or verify the result.",
  "Stay within scope and all existing permissions. Respect shorter user time limits. Stop when done, genuinely blocked, or asked to stop. The deadline is a limit, not a target.",
  "A final answer ends this turn. Use progress updates while useful work remains. Do not create automations to extend the turn.",
  "</persistent_mode>",
].join("\n");

export function instructions(deadline: number, now: number, clocks: ReadonlyMap<string, unknown>) {
  const lines = [guidance, `The task deadline is ${utc(deadline)}.`];
  if (clocks.has("curr_time")) lines.push("Use clock.curr_time to check UTC after long work.");
  if (clocks.has("sleep")) lines.push("Use clock.sleep only when waiting for an external event. Check progress after waking.");
  lines.push(`<current_time_reminder>It is ${utc(now)}.</current_time_reminder>`);
  return lines.join("\n");
}
