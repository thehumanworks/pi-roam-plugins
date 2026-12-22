// The scheduled tasks on the server: the kind over the store, and the scheduler that starts its runs.

import {
	type Admission,
	allow,
	type Caller,
	type Ctx,
	constant,
	defineFacet,
	deny,
	epochNow,
	type FacetHost,
	forbidden,
	invalid,
	NO_TIME,
	type PiRoamPrincipal,
	type Source,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { callerOf, serveSelections, Things, thingServer, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { checkMachine, machineAnswer, placedLocation } from "@earendil-works/pi-roam/v1/server/environments";
import {
	type LocationChoiceInputOrNull,
	type LocationChoiceOrNull,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { EveryTask, TaskKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { SessionRuns } from "./own.ts";
import { serveRunner, TaskRunner } from "./runner.ts";
import { localZone, nextAfter, placed, type Schedule, type ScheduleInput } from "./schedule.ts";
import { serveStore, TaskStore } from "./store.ts";

export default defineFacet((host) => {
	serveStore(host);
	serveRunner(host);
	serveSelections(host, [EveryTask]);
	serveSessionRuns(host);
	thingServer(host, TaskKind, {
		// Pages and workers still on version 1 while an update rolls out.
		accepts: {
			1: {
				state: { task: ({ maxRuns: _max, ran: _ran, ...old }) => old },
				methods: { change: { args: (old) => old, result: (now) => now } },
			},
		},
		implement: ({ thing: task, workspace, caller, self }) => {
			const store = self.get(TaskStore, {});
			const runner = self.get(TaskRunner, {});
			const runs = self.list("runs", [[store.runs.ofTask, { task }]], { first: 20 });
			return {
				task: () =>
					self.derive([self.liveQuery(store.tasks.one, { task }, { first: 1 })], ([{ rows }]) => {
						const row = rows[0];
						if (row === undefined) return GONE;
						const { task: _task, by: _by, madeAt: _madeAt, ...shown } = row;
						return shown;
					}),
				runs: () => runs.value,
				moreRuns: (ctx) => runs.more(ctx),
				change: async ({ schedule, location, ...rest }, ctx) => {
					// Whoever changes what a run does is whom it runs for: nobody acts with another's rights.
					const taken = [rest.prompt, rest.model, location, rest.worktree].some((field) => field !== undefined);
					const change = {
						...rest,
						...(schedule === undefined ? {} : { schedule: scheduleOf(schedule) }),
						...(location === undefined ? {} : { location: await locationOf(location, workspace, caller, ctx) }),
						...(taken ? { by: sourceOf(caller) } : {}),
					};
					await store.change({ task, change, now: epochNow() }, ctx);
					await runner.publish({ task }, ctx);
					return null;
				},
				runNow: (_args, ctx) => runner.runNow({ task }, ctx),
			};
		},
		making: async ({ thing: task, workspace, input, by }, ctx) => {
			const kind = await until((await ctx.get(WorkspaceKindOf, { workspace })).kind, (kind) => kind !== null, ctx);
			// An agent wakes itself, never another session's agent.
			if (kind === SessionWorkspace.name && by.kind === "agent" && (by.session as WorkspaceId) !== workspace)
				throw forbidden("scheduled: agents schedule tasks in their own session only", {
					message: messages.message("otherSession"),
				});
			const now = epochNow();
			const schedule = scheduleOf(input.schedule);
			await (await ctx.get(TaskStore, {})).create(
				{
					task: {
						task,
						prompt: input.prompt,
						maxRuns: input.maxRuns ?? 0,
						ran: 0,
						schedule,
						model: input.model ?? null,
						location: await locationOf(input.location ?? null, workspace, callerOf(by), ctx),
						worktree: input.worktree ?? false,
						tidy: input.tidy ?? false,
						enabled: true,
						nextAt: nextAfter(schedule, now),
						by,
						madeAt: now,
					},
				},
				ctx,
			);
		},
		made: async ({ thing: task }, ctx) => {
			await (await ctx.get(TaskRunner, {})).publish({ task }, ctx);
		},
		deleted: async (task, ctx) => {
			await (await ctx.get(TaskStore, {})).forget({ task }, ctx);
		},
	});
});

/** Serves `SessionRuns` on `host`: a session's own worker only. */
function serveSessionRuns(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		SessionRuns,
		({ session }, _principal, _admitted, self) => {
			const store = self.get(TaskStore, {});
			return { after: ({ run }, ctx) => store.after({ run, session }, ctx) };
		},
		{
			admit: ({ session }, principal) =>
				constant(principal.kind === "worker" && principal.session === session ? OWN_WORKER : NOT_OWN),
		},
	);
}

const OWN_WORKER: Admission<Record<string, never>> = allow({});

const NOT_OWN: Admission<never> = deny("scheduled: a session's own worker only");

/** What a task whose row is going shows until its holders are told it is gone. */
const GONE = {
	prompt: "",
	schedule: { kind: "manual" },
	model: null,
	location: null,
	worktree: false,
	tidy: false,
	enabled: false,
	nextAt: NO_TIME,
	maxRuns: 0,
	ran: 0,
} as const;

/** `asked` as it is stored, or the refusal saying what is wrong with it. */
function scheduleOf(asked: ScheduleInput): Schedule {
	const answer = placed(asked, epochNow(), localZone());
	if (answer.kind === "ok") return answer.schedule;
	const message = messages.message(answer.fault);
	throw invalid("args", `scheduled: ${messages.in(undefined).render(message)}`, { message });
}

/** `asked` with its folder as its machine writes it; refused where `caller` may not work on the machine. */
async function locationOf(
	asked: LocationChoiceInputOrNull,
	workspace: WorkspaceId,
	caller: Caller,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<LocationChoiceOrNull> {
	if (asked === null) return null;
	const machine = asked.kind === "folder" ? asked.location.machine : asked.machine;
	checkMachine(machine, caller, await machineAnswer(await ctx.get(Things, {}), workspace, machine, caller, ctx));
	return asked.kind === "folder"
		? { kind: "folder", location: await placedLocation(workspace, asked.location, ctx) }
		: asked;
}

/** Whom a run made by `caller` runs for. */
function sourceOf(caller: Caller): Source {
	switch (caller.kind) {
		case "person":
			return { kind: "person", person: caller.person };
		case "agent":
			return { kind: "agent", session: caller.session };
		case "server":
			return { kind: "manual" };
	}
}
