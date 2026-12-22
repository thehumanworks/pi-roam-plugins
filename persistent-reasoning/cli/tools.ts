import type { ContextWithSystemEvent } from "@earendil-works/pi-coding-agent";
import type { Route } from "../core/routes.ts";

export const CURRENT_TIME = "curr_time";
export const SLEEP = "sleep";
export const CLOCK = "persistent_clock";
export const CHECKPOINT = "persistent_checkpoint";
export const CHECK = "persistent_check";

// Internal receipts must never displace external evidence or authorize another check.
export function isControlTool(name: string) {
  return name === CURRENT_TIME || name === SLEEP || name === CLOCK || name === CHECKPOINT || name === CHECK;
}

// Pi replays historical tool additions even when it announces their removal.
// Don't hoist a deselected clock back into the live namespace on resume.
export function projectControls(messages: ContextWithSystemEvent["messages"], active: string[], route?: Route) {
  function keep({ name }: { name: string }) {
    if (!isControlTool(name)) return true;
    return active.includes(name) && (name === CURRENT_TIME || name === SLEEP ? route === "codex" : route === "local");
  }
  let changed = false;
  const projected = messages.map(message => {
    if (message.role !== "system") return message;
    const { toolsAdded, toolsRemoved, ...rest } = message;
    if ((!toolsAdded || toolsAdded.every(keep)) && (!toolsRemoved || toolsRemoved.every(keep))) return message;
    changed = true;
    const added = toolsAdded?.filter(keep);
    const removed = toolsRemoved?.filter(keep);
    return { ...rest, ...(added?.length ? { toolsAdded: added } : {}), ...(removed?.length ? { toolsRemoved: removed } : {}) };
  });
  if (changed) return projected;
}
