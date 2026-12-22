// The scheduled tasks' store on the server: every task and its runs. A due run is claimed in one transaction with the
// time of the next, so a run starts at most once however the server ends. It checks no caller: the things layer does.

import {
	and,
	arr,
	bool,
	EpochMs,
	eq,
	evolveTable,
	type FacetHost,
	gt,
	int,
	json,
	lte,
	method,
	NO_TIME,
	nullable,
	obj,
	opt,
	type PiRoamPrincipal,
	queries,
	query,
	SessionId,
	Source,
	type Static,
	str,
	type Tx,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { LocationChoiceOrNull, ModelChoiceOrNull } from "@earendil-works/pi-roam/v1/sessions";
import { Outcome, Run, RunId, RunNote, standingOf, TASK_FIELDS, TaskId, Trigger } from "./contract.ts";
import { messages } from "./messages.ts";
import { scheduledPlugin } from "./plugin.ts";
import { lastDue, nextAfter, Schedule } from "./schedule.ts";

/** A task as stored: `by`, whom its runs act for. */
const StoredTask = obj({ ...TASK_FIELDS, task: TaskId, by: Source, madeAt: EpochMs });

/** A task as stored (see the schema). */
export type StoredTask = Static<typeof StoredTask>;

/** The fields an edit may replace, each as stored. */
const StoredChange = obj({
	prompt: opt(str()),
	schedule: opt(Schedule),
	model: opt(ModelChoiceOrNull),
	location: opt(LocationChoiceOrNull),
	worktree: opt(bool()),
	tidy: opt(bool()),
	enabled: opt(bool()),
	maxRuns: opt(int()),
	by: opt(Source),
});

/** A run to start: the task as it was claimed, and which run of its schedule it is (0: by hand). */
const Claim = obj({ task: StoredTask, run: Run, number: int() });

/** A run to start (see the schema). */
export type Claim = Static<typeof Claim>;

/** The tasks and their runs. */
export const TaskStore = scheduledPlugin.local("store", {
	version: 2,
	params: {},
	members: {
		tasks: queries(StoredTask, { one: obj({ task: TaskId }) }),
		/** A task's runs, the newest first. */
		runs: queries(Run, { ofTask: obj({ task: TaskId }) }),
		/** The time of the next run of any task; `NO_TIME`: none waits. */
		earliest: EpochMs,
		create: method(obj({ task: StoredTask })),
		/**
		 * Replaces the fields given; a change of the schedule, the pause or the limit sets the next run anew from `now`. A
		 * limit where there was none counts from here.
		 */
		change: method(obj({ task: TaskId, change: StoredChange, now: EpochMs })),
		/** Claims every run due by `now`, one a task (the latest of those missed), and sets the time of its next. */
		claimDue: method(obj({ now: EpochMs }), arr(Claim)),
		/** Claims a run of `task` asked for by hand; `null`: no such task. */
		claimNow: method(obj({ task: TaskId, now: EpochMs }), nullable(Claim)),
		/** Records at `now` what came of `run`: one that did not start is given back to its task's limit. */
		settle: method(obj({ run: RunId, outcome: Outcome, now: EpochMs })),
		/** What follows `run` of session `session` now; `null` for another session's, or one no longer kept. */
		after: method(obj({ run: RunId, session: SessionId }), nullable(RunNote)),
		/** Fails at `now` the runs a server that ended left starting; answers their tasks. */
		failInterrupted: method(obj({ now: EpochMs }), arr(TaskId)),
		/** Forgets `task` and its runs. Safe to repeat. */
		forget: method(obj({ task: TaskId })),
	},
});

/** Tasks before they could have a limit: the history the next version follows, never edited. */
export const TasksV1 = scheduledPlugin.table("tasks", {
	version: 1,
	columns: {
		task: TaskId,
		prompt: str(),
		schedule: json(Schedule, { version: 1 }),
		model: json(ModelChoiceOrNull, { version: 1 }),
		location: json(LocationChoiceOrNull, { version: 1 }),
		worktree: bool(),
		tidy: bool(),
		enabled: bool(),
		nextAt: EpochMs,
		by: json(Source, { version: 1 }),
		madeAt: EpochMs,
	},
	key: ["task"],
	indexes: { by_next: ["nextAt"] },
});

/** `maxRuns` and `ran` as `Task` has them. */
const Tasks = evolveTable(TasksV1, (t) => t.add("maxRuns", int({ default: 0 })).add("ran", int({ default: 0 })));

/** Runs before they were counted. `starting`: whether its outcome is not known yet, for the index. */
export const RunsV1 = scheduledPlugin.table("runs", {
	version: 1,
	columns: {
		run: RunId,
		task: TaskId,
		dueAt: EpochMs,
		startedAt: EpochMs,
		trigger: json(Trigger, { version: 1 }),
		outcome: json(Outcome, { version: 1 }),
		starting: bool(),
	},
	key: ["run"],
	indexes: { by_task: ["task", "run"], by_starting: ["starting"] },
});

/** `number`: which run of its task's schedule it is, once started; 0 for one by hand or not counted. */
const Runs = evolveTable(RunsV1, (t) => t.add("number", int({ default: 0 })));

/** The runs a task keeps: the oldest go first. */
const RUNS_KEPT = 200;

/** A run later than this is a catch-up: Pi was off, or its computer asleep. */
const LATE_MS = 2 * 60_000;

/** A run missed for longer than this is never caught up. */
const CATCH_UP_MS = 7 * 24 * 60 * 60_000;

/** Serves `TaskStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(TaskStore, (_params, self) => {
		const tasks = self.table(Tasks);
		const runs = self.table(Runs);
		// by_next.
		const soonest = self.query(
			tasks,
			query(Tasks)
				.where((c) => gt(c.nextAt, NO_TIME))
				.orderBy((c) => c.nextAt, "asc"),
			1,
		);
		/** Adds a run of `task`, dropping the oldest past `RUNS_KEPT`. */
		const add = async (tx: Tx, task: TaskId, run: Run, number: number) => {
			tx.put(runs, { ...run, task, number, starting: run.outcome.kind === "starting" });
			// by_task: the runs past the newest kept.
			let kept = 1;
			const newest = query(Runs)
				.where((c) => eq(c.task, task))
				.orderBy((c) => c.run, "desc");
			for await (const old of tx.rows(runs, newest)) {
				if (old.run !== run.run && ++kept > RUNS_KEPT) tx.delete(runs, { run: old.run });
			}
		};
		/** Records that `row`'s run did not start: its number goes to the next one, which a limit may have held back. */
		const giveBack = async (tx: Tx, row: { task: TaskId; run: RunId; number: number }, now: EpochMs) => {
			if (row.number === 0) return;
			tx.update(runs, { run: row.run }, { number: 0 });
			const task = await tx.get(tasks, { task: row.task });
			if (task === undefined) return;
			const ran = Math.max(0, task.ran - 1);
			const nextAt = task.nextAt === NO_TIME ? nextRun({ ...task, ran }, now) : task.nextAt;
			tx.update(tasks, { task: row.task }, { ran, nextAt });
		};
		return {
			tasks: self.queries(
				tasks,
				{ map: (row): StoredTask => row },
				// The key.
				{ one: ({ task }: { task: TaskId }) => query(Tasks).where((c) => eq(c.task, task)) },
			),
			runs: self.queries(
				runs,
				{
					map: ({ run, dueAt, startedAt, trigger, outcome }) => ({ run, dueAt, startedAt, trigger, outcome }),
					reads: ["run", "dueAt", "startedAt", "trigger", "outcome"],
				},
				{
					// by_task.
					ofTask: ({ task }: { task: TaskId }) =>
						query(Runs)
							.where((c) => eq(c.task, task))
							.orderBy((c) => c.run, "desc"),
				},
			),
			earliest: self.derive([soonest], ([[next]]) => next?.nextAt ?? NO_TIME),
			create: ({ task }, ctx) =>
				self.tx(async (tx) => {
					tx.put(tasks, task);
					return null;
				}, ctx),
			change: ({ task, change, now }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(tasks, { task });
					if (row === undefined) return null;
					const ran = row.maxRuns === 0 && change.maxRuns !== undefined ? 0 : row.ran;
					const { schedule, enabled, maxRuns } = change;
					const again = [schedule, enabled, maxRuns].some((field) => field !== undefined);
					const nextAt = again ? nextRun({ ...row, ...change, ran }, now) : row.nextAt;
					tx.update(tasks, { task }, { ...change, ran, nextAt });
					return null;
				}, ctx),
			claimDue: ({ now }, ctx) =>
				self.tx(async (tx) => {
					const claims: Claim[] = [];
					// by_next.
					const due = query(Tasks).where((c) => and(gt(c.nextAt, NO_TIME), lte(c.nextAt, now)));
					for await (const task of tx.rows(tasks, due)) {
						const dueAt = lastDue(task.schedule, now);
						const missed = now - dueAt > CATCH_UP_MS;
						const run: Run = {
							run: newRun(),
							dueAt,
							startedAt: now,
							trigger: now - dueAt > LATE_MS ? "catch-up" : "schedule",
							outcome: missed ? { kind: "skipped", why: "missed" } : { kind: "starting" },
						};
						const number = missed ? 0 : task.ran + 1;
						const ran = missed ? task.ran : number;
						tx.update(tasks, { task: task.task }, { ran, nextAt: nextRun({ ...task, ran }, now) });
						await add(tx, task.task, run, number);
						if (!missed) claims.push({ task, run, number });
					}
					return claims;
				}, ctx),
			claimNow: ({ task, now }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(tasks, { task });
					if (row === undefined) return null;
					const run: Run = {
						run: newRun(),
						dueAt: now,
						startedAt: now,
						trigger: "manual",
						outcome: { kind: "starting" },
					};
					await add(tx, task, run, 0);
					return { task: row, run, number: 0 };
				}, ctx),
			settle: ({ run, outcome, now }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(runs, { run });
					// Its task may have been deleted meanwhile.
					if (row === undefined) return null;
					tx.update(runs, { run }, { outcome, starting: false });
					if (outcome.kind !== "started") await giveBack(tx, row, now);
					return null;
				}, ctx),
			after: ({ run, session }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(runs, { run });
					// Deleted with its task, or too old to be kept: nothing says which.
					if (row === undefined) return null;
					// A quick agent may be done before its run is recorded as started.
					const { outcome, number } = row;
					if (outcome.kind !== "starting" && (outcome.kind !== "started" || outcome.session !== session))
						return null;
					const task = await tx.get(tasks, { task: row.task });
					if (task === undefined) return null;
					const { maxRuns, ran, nextAt } = task;
					return {
						number,
						maxRuns: limitOf(task),
						ran: maxRuns === 0 ? 0 : ran,
						standing: standingOf(task),
						nextAt,
					};
				}, ctx),
			failInterrupted: ({ now }, ctx) =>
				self.tx(async (tx) => {
					const found = new Set<TaskId>();
					const problem = { message: messages.message("interrupted"), details: "" };
					// by_starting.
					for await (const row of tx.rows(
						runs,
						query(Runs).where((c) => eq(c.starting, true)),
					)) {
						tx.update(runs, { run: row.run }, { outcome: { kind: "failed", problem }, starting: false });
						await giveBack(tx, row, now);
						found.add(row.task);
					}
					return [...found];
				}, ctx),
			forget: ({ task }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(tasks, { task });
					tx.deleteWhere(runs, (c) => eq(c.task, task));
					return null;
				}, ctx),
		};
	});
}

/** The next run of `task` after `after`; `NO_TIME`: none, as it is paused, over or at its limit. */
function nextRun(task: Pick<StoredTask, "schedule" | "enabled" | "maxRuns" | "ran">, after: EpochMs): EpochMs {
	const max = limitOf(task);
	return !task.enabled || (max > 0 && task.ran >= max) ? NO_TIME : nextAfter(task.schedule, after);
}

/** How often `task`'s schedule may start it; 0: no limit, as any schedule that doesn't repeat. */
function limitOf({ schedule, maxRuns }: Pick<StoredTask, "schedule" | "maxRuns">): number {
	return schedule.kind === "cron" ? maxRuns : 0;
}

/** A new run's id: later ones sort after it. */
function newRun(): RunId {
	// Minted here: the one place a run's id is made.
	return uuidv7() as RunId;
}
