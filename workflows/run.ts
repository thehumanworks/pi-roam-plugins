// The store applies each event under its transaction. A terminal trace is immutable,
// including when an agent completes after Stop or acknowledges an old attempt.
import { type EpochMs, lit, NO_TIME, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { MAX_RESULT, NodeId, type Run, type Step, type StepReport } from "./contract.ts";

export const Change = union([
	obj({ kind: lit("start"), id: NodeId }),
	obj({ kind: lit("finish"), id: NodeId, result: opt(str({ max: MAX_RESULT })), format: opt(oneOf("json", "text")) }),
	obj({ kind: lit("fail"), message: str({ max: 500 }) }),
	obj({ kind: lit("cancel") }),
	obj({ kind: lit("interrupt") }),
]);
export type Change = Static<typeof Change>;
export function pending(
	steps: readonly Step[],
	run: string,
	revision: number,
	source: Run["source"],
	now: EpochMs,
): Run {
	return {
		run,
		revision,
		source,
		startedAt: now,
		finishedAt: NO_TIME,
		state: "running",
		steps: steps.map(({ id, label, kind }) => ({
			id,
			label,
			kind,
			state: "pending",
			startedAt: NO_TIME,
			finishedAt: NO_TIME,
		})),
	};
}
export function transition(current: Run, event: Change, now: EpochMs): Run {
	if (current.state !== "running") return current;
	const at = current.steps.findIndex((step) => step.state !== "succeeded");
	const next = current.steps[at];
	if (!next) return current;
	// The wall clock can roll back between steps or across a server restart.
	const time = current.steps.reduce(
		(latest, step) => Math.max(latest, step.finishedAt),
		Math.max(current.startedAt, next.startedAt, now),
	) as EpochMs;
	if (event.kind === "start" || event.kind === "finish") {
		if (next.id !== event.id) return current;
		const steps = [...current.steps];
		if (event.kind === "start") {
			if (next.state !== "pending") return current;
			steps[at] = { ...next, state: "running", startedAt: time };
			return { ...current, steps };
		}
		if (next.state !== "running") return current;
		const { kind: _kind, ...fields } = event;
		steps[at] = { ...next, ...fields, state: "succeeded", finishedAt: time };
		return at === steps.length - 1
			? { ...current, steps, state: "succeeded", finishedAt: time }
			: { ...current, steps };
	}
	const state = event.kind === "cancel" ? "cancelled" : event.kind === "interrupt" ? "interrupted" : "failed";
	const reason =
		event.kind === "fail"
			? event.message
			: event.kind === "interrupt"
				? "Pi stopped during this run. It was not retried."
				: undefined;
	const fields = reason ? { error: reason } : {};
	const steps = current.steps.map((step, i): StepReport => {
		if (i < at) return step;
		if (i > at || (step.state === "pending" && event.kind !== "fail")) return { ...step, state: "skipped" };
		return { ...step, ...fields, state, startedAt: step.startedAt || time, finishedAt: time };
	});
	return { ...current, ...fields, state, steps, finishedAt: time };
}
