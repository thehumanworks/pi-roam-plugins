// Pure time decisions shared by both hosts. Absolute times are epoch milliseconds.
export const WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_SLEEP_MS = 12 * 60 * 60 * 1000;

export function utc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ") + " UTC";
}

export function turnDeadline(previous: { first: number; deadline: number }, first: number, now: number) {
  return first === previous.first ? previous.deadline : now + WINDOW_MS;
}

// The saved anchor survives settlement for Continue. It authorizes nothing
// until the host reports a live run with that same, non-zero entry ID.
export function activeDeadline(saved: { first: number; deadline: number }, first: number | undefined) {
  return first && first === saved.first ? saved.deadline : 0;
}

export function isExpired(deadline: number, now: number) {
  return !Number.isFinite(deadline) || !Number.isFinite(now) || now >= deadline;
}

export function sleepUntil(deadline: number, now: number, durationMs: number) {
  return Math.min(deadline, now + durationMs);
}
