import { setTimeout as delay } from "node:timers/promises";
import { sleepUntil } from "../core/budget.ts";

/** Both clocks poll Pi for queued messages. Aborting cancels the timer immediately. */
export async function waitUntil(
  deadline: number, durationMs: number, signal: AbortSignal, pending: () => boolean,
  now = Date.now, sleep = delay<void>,
) {
  const until = sleepUntil(deadline, now(), durationMs);
  while (true) {
    signal.throwIfAborted();
    const current = now();
    if (current >= until || pending()) return current;
    await sleep(Math.min(1000, until - current), undefined, { signal });
  }
}
