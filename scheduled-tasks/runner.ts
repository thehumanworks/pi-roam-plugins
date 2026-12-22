// The scheduler: wakes for the next run due, claims it and starts it. It looks at least every `TICK_MS`, as a sleeping
// computer's timers stand still: after a wake a missed run is caught up within that time. A run whose task's last one is
// still going is skipped, never queued. It lives as long as the server; what it knows is in the store.

import {
	type Context,
	type Ctx,
	type EpochMs,
	epochNow,
	type FacetHost,
	invalid,
	type MessageData,
	MessageSchema,
	method,
	NO_TIME,
	obj,
	type PiRoamPrincipal,
	type Problem,
	reportError,
	sleep,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { checkValue, ServerRuntime, setRowFacts, Things } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import type { SessionSummary } from "@earendil-works/pi-roam/v1/sessions";
import { type Outcome, RunId, standingOf, TaskId, TaskKind, type TaskSummary } from "./contract.ts";
import { messages } from "./messages.ts";
import { scheduledPlugin } from "./plugin.ts";
import { startRun } from "./start-run.ts";
import { type Claim, TaskStore } from "./store.ts";

/** The scheduler, for this plugin's server code. */
export const TaskRunner = scheduledPlugin.local("runner", {
	version: 1,
	params: {},
	members: {
		/** Starts a run of `task` now; answers its id once it is claimed. */
		runNow: method(obj({ task: TaskId }), RunId),
		/** Shows `task` in lists as it is stored now. */
		publish: method(obj({ task: TaskId })),
	},
});

/** The longest it waits before it looks at the clock again. */
const TICK_MS = 30_000;

/** How many of the runs due together start at once: each new session starts a process. */
const AT_ONCE = 4;

/** How long a run may take to start. */
const START_MS = 5 * 60_000;

/** Serves `TaskRunner` on `host`. */
export function serveRunner(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(TaskRunner, (_params, self) => {
		const store = self.get(TaskStore, {});
		const things = self.get(Things, {});
		const runtime = self.registry(ServerRuntime);
		const machines = self.registry(MachineConnections);
		/** The object's own context while it lives: what a run starts under, after its caller was answered. */
		const live = Promise.withResolvers<Ctx<PiRoamPrincipal>>();
		/** Ends the scheduler's wait: another run is next now. */
		let wake = () => {};
		self.on(store.earliest, () => wake());

		const publish = async (task: TaskId, ctx: Context) => {
			const [row] = (await store.tasks.one.page({ task }, 1, ctx)).items;
			// Not in the World: archived with its place, or gone; nothing lists it.
			if (row === undefined || (await things.factsOf({ rows: [task] }, ctx)).length === 0) return;
			const [last] = (await store.runs.ofTask.page({ task }, 1, ctx)).items;
			const summary: TaskSummary = {
				standing: standingOf(row),
				schedule: row.schedule,
				nextAt: row.nextAt,
				order: row.nextAt === NO_TIME ? Number.MAX_SAFE_INTEGER : row.nextAt,
			};
			const attention = last?.outcome.kind === "failed" ? "failed" : "none";
			await setRowFacts(
				things,
				TaskKind,
				{ row: task, touchedAt: last?.dueAt ?? row.madeAt, attention, summary },
				ctx,
			);
		};

		/** Whether the run of `claim`'s task before it is still going. */
		const busy = async ({ task, run }: Claim, ctx: Context) => {
			const newest = (await store.runs.ofTask.page({ task: task.task }, 20, ctx)).items;
			const before = newest.find((one) => one.run < run.run && one.outcome.kind !== "skipped");
			if (before?.outcome.kind === "starting") return true;
			if (before?.outcome.kind !== "started") return false;
			const [facts] = await things.factsOf({ rows: [before.outcome.session] }, ctx);
			// The sessions plugin's summary; none for a session archived since.
			const summary = facts?.summary as SessionSummary | null | undefined;
			return summary?.run === "busy" && summary.answeredAt < before.startedAt;
		};

		/** Starts `claim`'s run and records what came of it; never rejects. */
		const start = async (claim: Claim, ctx: Context) => {
			const bounded = withAbortSignal(AbortSignal.timeout(START_MS), ctx);
			let outcome: Outcome;
			try {
				outcome =
					claim.run.trigger !== "manual" && (await busy(claim, ctx))
						? { kind: "skipped", why: "busy" }
						: await runtime.value.host.root((root) => startRun(claim, machines.value, root), bounded);
			} catch (error) {
				// The server ends: the next one's start fails what was left starting.
				if (ctx.abortSignal?.aborted === true) return;
				const slow = bounded.abortSignal?.aborted === true;
				outcome = {
					kind: "failed",
					problem: slow ? { message: messages.message("slow"), details: "" } : problemOf(error),
				};
			}
			try {
				await store.settle({ run: claim.run.run, outcome, now: epochNow() }, ctx);
				await publish(claim.task.task, ctx);
			} catch (error) {
				if (ctx.abortSignal?.aborted !== true) reportError("scheduled: a run was not recorded", error, ctx);
			}
		};

		self.onLive(async (ctx) => {
			live.resolve(ctx);
			for (const task of await store.failInterrupted({ now: epochNow() }, ctx)) await publish(task, ctx);
			while (ctx.abortSignal?.aborted !== true) {
				const woken = new Promise<void>((resolve) => {
					wake = resolve;
				});
				const claims = await store.claimDue({ now: epochNow() }, ctx);
				// Not awaited: a session slow to start holds up no other task. `start` never rejects.
				void inTurns(claims, (claim) => start(claim, ctx));
				await Promise.race([woken, sleep(waitFor(store.earliest.value), ctx)]);
			}
		});

		return {
			runNow: async ({ task }, ctx) => {
				const claim = await store.claimNow({ task, now: epochNow() }, ctx);
				if (claim === null) throw invalid("args", `scheduled: no task ${task}`);
				void start(claim, await live.promise);
				return claim.run.run;
			},
			publish: ({ task }, ctx) => publish(task, ctx).then(() => null),
		};
	});
}

/** How long to wait for a run due at `next` (`NO_TIME`: none), at most a tick. */
function waitFor(next: EpochMs): number {
	return next === NO_TIME ? TICK_MS : Math.min(TICK_MS, Math.max(0, next - epochNow()));
}

/** Runs `fn` over `items`, `AT_ONCE` at a time. */
async function inTurns<T>(items: readonly T[], fn: (item: T) => Promise<void>): Promise<void> {
	const left = items.values();
	await Promise.all(
		Array.from({ length: AT_ONCE }, async () => {
			for (const item of left) await fn(item);
		}),
	);
}

/** What went wrong: in the words `error` carries for people, else the plugin's own; its text as the details. */
function problemOf(error: unknown): Problem {
	const details = error instanceof Error ? error.message : String(error);
	return { message: messageIn(error) ?? messages.message("failed"), details };
}

/** The message for people `error` carries in its details, as Pi Roam's refusals do; none otherwise. */
function messageIn(error: unknown): MessageData | undefined {
	if (!(error instanceof Error) || !("details" in error)) return undefined;
	const { details } = error;
	if (typeof details !== "object" || details === null || !("message" in details)) return undefined;
	// Checked: a refusal's details are any plugin's.
	return checkValue(MessageSchema, details.message) === undefined ? (details.message as MessageData) : undefined;
}
