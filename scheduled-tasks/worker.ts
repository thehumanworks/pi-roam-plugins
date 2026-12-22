// The agents' tools for scheduled tasks: make one, read one with its last runs, change one, run one now. Removing,
// renaming and listing them are the workspace tools' own. Nothing is held: each tool opens the task for its call.

import {
	agentKind,
	agentTool,
	arr,
	defineFacet,
	described,
	epochNow,
	epochPlus,
	obj,
	opt,
	str,
	Workspace,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	MAKER_NOTE,
	makeAsAgents,
	type SessionObjects,
	thingTools,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { CHANGE_FIELDS, INPUT_FIELDS, Run, RunId, Task, TaskId, TaskKind } from "./contract.ts";
import { noteRuns } from "./note-runs.ts";
import { localZone, type ScheduleInput, wallClock } from "./schedule.ts";

export default defineFacet((host, self) => {
	noteRuns(host);
	thingTools(self, TaskKind, {
		description:
			"Scheduled tasks: prompts that run by themselves later, once or again and again (reminders, follow-ups, " +
			"daily reports). A task in your session comes back to this chat; one in a place starts a new session each run.",
		tools: ({ here }) => [make(here), read(), change(), runNow()],
	});
});

/** Where a task's id comes from, as the tools' descriptions say it. */
const TASK_FROM = `\`task\` from ${agentTool(Workspace.name, "things")} or a make's answer`;

const SCHEDULE_NOTE =
	'`schedule`: `{ kind: "in", minutes }`, once from now; `{ kind: "once", at }`, once at a local time ' +
	'("2026-12-23T15:00"); `{ kind: "cron", expression, until? }`, again and again by a five-field cron expression ' +
	'("0 9 * * 1-5": 09:00 on weekdays; "*/10 * * * *": every ten minutes), through the day `until` ("2027-01-22"); ' +
	"or `{ kind: \"manual\" }`, only when run by hand. Times are this Pi's computer's unless `timeZone` (IANA) says " +
	"otherwise. `maxRuns`: how many times a repeating task runs before it stops by itself (left out or 0: no limit); " +
	"when a person says how often, set it, and never have the prompt count runs. Under each answer Pi shows the next run " +
	"and, with a limit, which run it was of how many: the prompt needs to ask for neither.";

const SESSION_NOTE =
	"For a task in a place only: `model` and `location` (`null` or left out: the place's session defaults; give a model where those name none), " +
	"`worktree` (each run in a new Git worktree of that folder), `tidy` (a run with nothing to report archives its " +
	"session).";

/** How long a repeating task an agent makes in its own session lasts when it says nothing. */
const LASTS_MS = 30 * 24 * 60 * 60_000;

/** `make`: a task in the session, or in `workspace`. */
function make(here: SessionObjects["here"]) {
	return defineTool({
		name: "make",
		description:
			"Schedules a prompt, when a person asked for something later or repeatedly. Without `workspace` it lives in " +
			"your session and each run comes back to this chat with what it knows (a follow-up, a reminder); a repeating " +
			"one then ends after 30 days unless `until` or `maxRuns` says otherwise. In a place " +
			`(${WORKSPACE_FROM}) each run starts a new session there that knows only the prompt. Where you may not make ` +
			`one, propose it with ${agentTool(Workspace.name, "request")}({ kind: "${agentKind(TaskKind.name)}", workspace, why, ` +
			"prefill }): a person reviews and makes it. Write the prompt whole: what to do, how to tell whether there is " +
			`anything to report, when to stop. ${SCHEDULE_NOTE} ${SESSION_NOTE} Answers \`{ task }\`. ${MAKER_NOTE}`,
		parameters: obj({ workspace: opt(WorkspaceId), name: str({ min: 1, max: 200 }), ...INPUT_FIELDS }),
		structuredOutputSchema: obj({ task: TaskId }),
		execute: async ({ workspace, name, ...given }, _api, context) => {
			const input = workspace === undefined ? { ...given, schedule: ending(given.schedule, given.maxRuns) } : given;
			const task = await chord((ctx) => makeAsAgents(here, workspace, TaskKind, { name, input }, ctx), context);
			return answered({ task });
		},
	});
}

/** `schedule` with an end, where it repeats and has neither one nor a limit of `maxRuns` runs. */
function ending(schedule: ScheduleInput, maxRuns = 0): ScheduleInput {
	if (schedule.kind !== "cron" || schedule.until !== undefined || maxRuns > 0) return schedule;
	const last = wallClock(epochPlus(epochNow(), LASTS_MS), schedule.timeZone ?? localZone());
	return { ...schedule, until: last.slice(0, 10) };
}

/** `read`: a task and its last runs. */
function read() {
	return defineTool({
		name: "read",
		description:
			`Reads a task (${TASK_FROM}): its prompt, schedule, next run (\`nextAt\`, epoch ms; 0: none), how often its schedule started it (\`ran\`) and its last ` +
			"runs, the newest first, each with the session it started or why it didn't.",
		parameters: obj({ task: TaskId }),
		structuredOutputSchema: obj({ task: Task, runs: arr(Run) }),
		replay: "safe",
		execute: async ({ task }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const held = await getThingWith(TaskKind, task, "read", ctx);
					// The runs are sent only while followed: one look, then let go.
					const runs = await held.runs.watch(ctx);
					const { rows } = runs.value;
					await runs.stop();
					return { task: held.task.value, runs: [...rows] };
				}, context),
			),
	});
}

/** `change`: the fields given replace a task's. */
function change() {
	return defineTool({
		name: "change",
		description:
			`Changes a task you may edit (${TASK_FROM}): the fields you give replace theirs; \`enabled: false\` pauses it, ` +
			`\`true\` resumes it. ${SCHEDULE_NOTE} ${SESSION_NOTE} Answers the task as it is now.`,
		parameters: obj({ task: TaskId, ...CHANGE_FIELDS }),
		structuredOutputSchema: Task,
		execute: async ({ task, ...given }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const held = await getThingWith(TaskKind, task, "edit", ctx);
					await held.change(given, ctx);
					return held.task.value;
				}, context),
			),
	});
}

/** `run-now`: a run started by hand. */
function runNow() {
	return defineTool({
		name: "run-now",
		description: `Runs a task now, whatever its schedule (${TASK_FROM}). Answers \`{ run }\`: read the task for what came of it.`,
		parameters: obj({ task: TaskId }),
		structuredOutputSchema: obj({ run: described(RunId, "The run's id, as the task's runs list it.") }),
		execute: async ({ task }, _api, context) =>
			answered({
				run: await chord(async (ctx) => (await getThingWith(TaskKind, task, "run", ctx)).runNow({}, ctx), context),
			}),
	});
}
