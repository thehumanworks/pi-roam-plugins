// The task kind (`nothumanwork.scheduled.task`): a prompt and when it runs. Where a task lives decides what a run is: in
// a session, the prompt comes back to that chat; anywhere else (Global, a project), each run starts a new session there.
// Data only: every facet imports it.

import {
	type Brand,
	bool,
	defineSummary,
	EpochMs,
	editor,
	type IdOf,
	int,
	listOf,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Problem,
	participant,
	SessionId,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import {
	LocationChoiceInputOrNull,
	LocationChoiceOrNull,
	ModelChoiceOrNull,
} from "@earendil-works/pi-roam/v1/sessions";
import { messages } from "./messages.ts";
import { scheduledPlugin } from "./plugin.ts";
import { Schedule, ScheduleInput } from "./schedule.ts";

export { messages } from "./messages.ts";

/** What a run is asked to do, in words. */
const Prompt = str({ min: 1, max: 50_000 });

/**
 * A task as version 1 of the kind had it. What a new session gets, for a task that starts one: `model` and `location` (`null`:
 * the place's session defaults), `worktree` (a Git worktree of that folder, made for the run) and `tidy` (the agent
 * archives a run with nothing to report). `enabled` is the person's pause; `nextAt` the next run (`NO_TIME`: none).
 */
const TASK_FIELDS_V1 = {
	prompt: Prompt,
	schedule: Schedule,
	model: ModelChoiceOrNull,
	location: LocationChoiceOrNull,
	worktree: bool(),
	tidy: bool(),
	enabled: bool(),
	nextAt: EpochMs,
};

/**
 * A task as its readers see it: version 1's, and how often its schedule may start it (`maxRuns`; 0: no limit) and has
 * (`ran`, counted anew when a limit is first set). A run by hand, one skipped and one that could not start don't count.
 */
export const TASK_FIELDS = { ...TASK_FIELDS_V1, maxRuns: int({ min: 0 }), ran: int({ min: 0 }) };

/** A task as its readers see it (see `TASK_FIELDS`). */
export const Task = obj(TASK_FIELDS);

/** A task as its readers see it (see the schema). */
export type Task = Static<typeof Task>;

/** What a make may set beside the prompt and the schedule, and an edit of a new session's start. */
const SessionFields = {
	model: opt(ModelChoiceOrNull),
	location: opt(LocationChoiceInputOrNull),
	worktree: opt(bool()),
	tidy: opt(bool()),
};

/** How often a repeating schedule may start a task, as asked: 0 is no limit. */
const MaxRuns = int({ min: 0, max: 9_999 });

const INPUT_FIELDS_V1 = { prompt: Prompt, schedule: ScheduleInput, ...SessionFields };

/** What a task is made with. */
export const INPUT_FIELDS = { ...INPUT_FIELDS_V1, maxRuns: opt(MaxRuns) };

/** What a task is made with (see `INPUT_FIELDS`). */
export const TaskInput = obj(INPUT_FIELDS);

/** What a task is made with (see the schema). */
export type TaskInput = Static<typeof TaskInput>;

const CHANGE_FIELDS_V1 = {
	prompt: opt(Prompt),
	schedule: opt(ScheduleInput),
	...SessionFields,
	enabled: opt(bool()),
};

/** An edit of a task: the fields given replace theirs, the others stay. */
export const CHANGE_FIELDS = { ...CHANGE_FIELDS_V1, maxRuns: opt(MaxRuns) };

/** An edit of a task (see `CHANGE_FIELDS`). */
export const TaskChange = obj(CHANGE_FIELDS);

/** An edit of a task (see the schema). */
export type TaskChange = Static<typeof TaskChange>;

/** A run's id. */
export type RunId = Brand<string, "nothumanwork.scheduled.run">;
export const RunId = str<RunId>();

/** Why a run started: its time came, its time had passed while Pi wasn't running, or someone pressed Run now. */
export const Trigger = oneOf("schedule", "catch-up", "manual");

/** Why a run started (see the schema). */
export type Trigger = Static<typeof Trigger>;

/**
 * What came of a run: `started`, handed to the agent of `session`, whose own state says the rest; `skipped`, as the run
 * before was still going (`busy`), its time passed over a week ago (`missed`) or its place is archived (`away`).
 */
export const Outcome = union([
	obj({ kind: lit("starting") }),
	obj({ kind: lit("started"), session: SessionId }),
	obj({ kind: lit("skipped"), why: oneOf("busy", "missed", "away") }),
	obj({ kind: lit("failed"), problem: Problem }),
]);

/** What came of a run (see the schema). */
export type Outcome = Static<typeof Outcome>;

/** One run of a task: when it was due, when it was started, why, and what came of it. */
export const Run = obj({ run: RunId, dueAt: EpochMs, startedAt: EpochMs, trigger: Trigger, outcome: Outcome });

/** One run of a task (see the schema). */
export type Run = Static<typeof Run>;

/** Where a task stands: waiting for its next run, paused, with no run left, or only ever run by hand. */
export const Standing = oneOf("active", "paused", "done", "manual");

/** Where a task stands (see the schema). */
export type Standing = Static<typeof Standing>;

/** Where `task` stands. */
export function standingOf({ schedule, enabled, nextAt }: Pick<Task, "schedule" | "enabled" | "nextAt">): Standing {
	if (schedule.kind === "manual") return "manual";
	if (!enabled) return "paused";
	return nextAt === 0 ? "done" : "active";
}

/** What every list shows of a task, never its prompt. `order`: its next run's time, those with none after every other. */
export const TaskSummary = defineSummary({
	version: 1,
	schema: obj({ standing: Standing, schedule: Schedule, nextAt: EpochMs, order: int() }),
	fields: ["order"],
});

/** What every list shows of a task (see `TaskSummary`). */
export type TaskSummary = Static<typeof TaskSummary.schema>;

/** Version 1 of the kind, before a task could have a limit: the history the next one follows, never edited. */
const TaskKindV1 = scheduledPlugin.thing("task", {
	version: 1,
	make: { atLeast: editor },
	input: obj(INPUT_FIELDS_V1),
	state: { task: obj(TASK_FIELDS_V1), runs: listOf(Run) },
	methods: {
		/** Changes the fields given. Changing what a run does makes the caller the one it runs for. */
		change: method(obj(CHANGE_FIELDS_V1)),
		/** Runs it now, whatever its schedule; answers the run's id at once. */
		runNow: method(obj({}), RunId),
		/** Loads the next older runs into `runs`. */
		moreRuns: method(),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["task", "runs", "moreRuns"], atLeast: viewer },
		run: { label: messages.message("tickRun"), gives: ["read", "runNow"], atLeast: participant },
		edit: { label: messages.message("tickEdit"), gives: ["read", "run", "change"], atLeast: editor },
	},
	summary: TaskSummary,
});

/** A scheduled task (see the file's head). */
export const TaskKind = TaskKindV1.evolve((e) => e.state("task", Task).method("change", TaskChange, nul()), {
	input: TaskInput,
});

/** A task's id (see `TaskKind`). */
export type TaskId = IdOf<typeof TaskKind>;
export const TaskId = str<TaskId>();

/** A task's view: its prompt, its schedule, its runs. */
export const TaskView = scheduledPlugin.view("task");

/** The Scheduled app: every task the reader sees, wherever it lives. */
export const ScheduledApp = scheduledPlugin.view("app");

/** Every task the reader is let in on, the soonest next run first. */
export const EveryTask = scheduledPlugin.selection("every-task", {
	kinds: [TaskKind],
	depth: "everything",
	sort: [{ by: "summary", field: "order", dir: "asc" }],
});

/** A run's prompt in its session's transcript: whose it is, what it said, when it was due. */
export type RunEntryData = {
	readonly task: TaskId;
	readonly name: string;
	readonly prompt: string;
	readonly dueAt: EpochMs;
	readonly trigger: Trigger;
	/** None in runs of version 0.1.0. */
	readonly run?: RunId;
};

/** A run's prompt in its session's transcript (see `RunEntryData`). */
export const RunEntry = scheduledPlugin.entry<RunEntryData>("run");

/**
 * What follows a run, as it stood once its agent was done: which run of the schedule it was (0: started by hand), how
 * many there are to be and have been (`Task`'s `maxRuns` and `ran`), where the task stands and its next run (`NO_TIME`:
 * none).
 */
export const RunNote = obj({
	number: int(),
	maxRuns: int(),
	ran: int(),
	standing: Standing,
	nextAt: EpochMs,
});

/** What follows a run (see the schema). */
export type RunNote = Static<typeof RunNote>;

/** What follows a run, in its session's transcript: for people, the agent never reads it (see `RunNote`). */
export const RunNoteEntry = scheduledPlugin.entry<RunNote>("run-note");
