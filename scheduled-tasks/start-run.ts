// Starts one claimed run: finds where its task lives now, checks that whom it runs for may still do this there, then
// hands the prompt to an agent: the chat's own for a task living in a session, a new session's anywhere else. The
// agent's work is the session's to show; a run has started once the prompt is placed.

import {
	type Ctx,
	callerKeyOf,
	forbidden,
	invalid,
	isChordError,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	sessionOf,
	ThingPlace,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { callerOf, makeWorkspace, SessionAccess, Things, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import type { MachineKeep } from "@earendil-works/pi-roam/v1/server/environments";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { type LocationChoiceOrNull, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type Outcome, type Run, RunEntry, type RunEntryData } from "./contract.ts";
import { messages } from "./messages.ts";
import { scheduledPlugin } from "./plugin.ts";
import { runText } from "./run-text.ts";
import { localZone, wallClock } from "./schedule.ts";
import type { Claim, StoredTask } from "./store.ts";
import { makeWorktree } from "./worktree.ts";

/** Starts `claim`'s run as the server (`root`); answers what came of it, or throws why it could not start. */
export async function startRun(
	{ task, run, number }: Claim,
	keep: MachineKeep,
	root: Ctx<PiRoamPrincipal>,
): Promise<Outcome> {
	const place = await placeOf(task, root);
	if (place === undefined) return { kind: "skipped", why: "away" };
	const things = await root.get(Things, {});
	const name = (await things.nameOf({ thing: task.task }, root)) ?? "";
	const kind = await until(
		(await root.get(WorkspaceKindOf, { workspace: place })).kind,
		(kind) => kind !== null,
		root,
	);
	const chat = kind === SessionWorkspace.name ? sessionOf(place) : undefined;
	if (chat !== undefined) await checkMaySend(task, chat, root);
	const session = chat ?? (await newSession(task, run, name, place, things, keep, root));
	const data: RunEntryData = {
		task: task.task,
		name,
		prompt: task.prompt,
		dueAt: run.dueAt,
		trigger: run.trigger,
		run: run.run,
	};
	await (await root.get(SessionControl, { session })).send(
		{
			text: runText({ task, run, number }, name, chat === undefined ? "session" : "chat", zoneOf(task)),
			// Its own line in the transcript already names the task.
			author: { kind: "plugin", plugin: scheduledPlugin.name, name: "Scheduled task" },
			entry: { kind: RunEntry.kind, data },
			requestId: run.run,
			whenBusy: "followUp",
		},
		root,
	);
	return { kind: "started", session };
}

/** The workspace `task` lives in now; none while it is archived (or gone). */
async function placeOf(task: StoredTask, root: Ctx<PiRoamPrincipal>): Promise<WorkspaceId | undefined> {
	try {
		return (await root.get(ThingPlace, { thing: task.task })).workspace.value;
	} catch (error) {
		if (isChordError(error, "forbidden")) return undefined;
		throw error;
	}
}

/** Refuses unless whom `task` runs for may write to `session`'s agent now; its own agent always may. */
async function checkMaySend(task: StoredTask, session: SessionId, root: Ctx<PiRoamPrincipal>): Promise<void> {
	const { by } = task;
	if (by.kind === "agent" && by.session === session) return;
	const access = await root.get(SessionAccess, { session, callerKey: callerKeyOf(callerOf(by)) });
	const answer = await until(access.answer, (now) => now !== undefined, root);
	if (answer?.ticks.includes("send") !== true)
		throw forbidden("scheduled: whom the task runs for may not send to this session", {
			message: messages.message("mayNotSend"),
		});
}

/** Makes `run`'s session in `place`, as whom `task` runs for. */
async function newSession(
	task: StoredTask,
	run: Run,
	name: string,
	place: WorkspaceId,
	things: Reference<typeof Things>,
	keep: MachineKeep,
	root: Ctx<PiRoamPrincipal>,
): Promise<SessionId> {
	const caller = callerOf(task.by);
	// Server code may make anything: whether they still may is asked here, at each run.
	const answer = await things.answerOf({ workspace: place, thing: place, callerKey: callerKeyOf(caller) }, root);
	if (answer?.makes?.includes(SessionWorkspace.name) !== true)
		throw forbidden("scheduled: whom the task runs for may not make sessions here", {
			message: messages.message("mayNotMake"),
		});
	const defaults = await nearestDefaults(place, root);
	// A session with no model would start and never answer.
	if (task.model === null && defaults.model === null)
		throw invalid("args", "scheduled: no model", { message: messages.message("noModel") });
	let location: LocationChoiceOrNull = task.location;
	if (task.worktree) {
		const from = location ?? defaults.location;
		if (from?.kind !== "folder")
			throw invalid("args", "scheduled: a worktree needs a folder", { message: messages.message("noFolder") });
		const made = await makeWorktree({ things, keep, workspace: place, caller }, from.location, run.run, root);
		location = { kind: "folder", location: made };
	}
	const { workspace } = await makeWorkspace(
		things,
		SessionWorkspace,
		{
			workspace: place,
			// When it ran tells a task's sessions apart in a list.
			name: `${name.slice(0, 180)} · ${wallClock(run.dueAt, zoneOf(task)).slice(5).replace("T", " ")}`,
			input: {
				...(task.model === null ? {} : { model: task.model }),
				...(location === null ? {} : { location }),
			},
			by: task.by,
		},
		root,
	);
	return sessionOf(workspace);
}

/** The time zone `task`'s times are said in. */
function zoneOf({ schedule }: StoredTask): string {
	return schedule.kind === "manual" ? localZone() : schedule.timeZone;
}
