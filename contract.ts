// The same methods serve the page and the tools. Only people can opt into unattended execution.
import {
	arr,
	bool,
	defineSummary,
	EpochMs,
	editor,
	type IdOf,
	int,
	method,
	nullable,
	obj,
	oneOf,
	opt,
	participant,
	SessionId,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { workflowsPlugin } from "./plugin.ts";
import { Bindings, Graph, MAX_NODES, MAX_RESULT, MAX_TEXT, Mode, NodeId } from "./schema.ts";

export { messages } from "./messages.ts";
export * from "./schema.ts";

export const Revision = int({ min: 1 });
// Public identifier of the current webhook activation, independent of its bearer and digest.
const Generation = opt(str());
export const Saved = obj({
	revision: Revision,
	graph: Graph,
	updatedAt: EpochMs,
	enabled: bool(),
	nextAt: EpochMs,
	generation: Generation,
});
export type Saved = Static<typeof Saved>;
export const RunId = str({ min: 1, max: 64 });
export const Phase = oneOf("running", "succeeded", "failed", "cancelled", "interrupted");
export const StepReport = obj({
	id: NodeId,
	label: str(),
	kind: oneOf("trigger", "input", "agent", "output"),
	state: oneOf("pending", "running", "succeeded", "failed", "skipped", "cancelled", "interrupted"),
	startedAt: EpochMs,
	finishedAt: EpochMs,
	result: opt(str({ max: MAX_RESULT })),
	format: opt(oneOf("text", "json")),
	error: opt(str({ max: 500 })),
});
export type StepReport = Static<typeof StepReport>;
export const Run = obj({
	run: RunId,
	revision: Revision,
	source: Mode,
	state: Phase,
	startedAt: EpochMs,
	finishedAt: EpochMs,
	steps: arr(StepReport, { max: MAX_NODES }),
	error: opt(str({ max: 500 })),
});
export type Run = Static<typeof Run>;
/** Where Pi Durable keeps an agent step's conversation. Reading it needs access to that session. */
const AGENT_SESSION = { session: SessionId, conversation: ConversationKey };
export const AgentSession = obj(AGENT_SESSION);
export type AgentSession = Static<typeof AgentSession>;
export const StepSession = obj({ run: RunId, step: NodeId, ...AGENT_SESSION });
export type StepSession = Static<typeof StepSession>;
export const HISTORY_LIMIT = 12;
export const History = arr(Run, { max: HISTORY_LIMIT });
export const WorkflowSummary = defineSummary({
	version: 1,
	schema: obj({ mode: Mode, steps: int(), ready: bool(), enabled: bool(), updatedAt: EpochMs }),
	fields: ["updatedAt"],
});
export const Make = obj({ graph: Graph });
export const Save = obj({ revision: Revision, graph: Graph });
export const LaunchFields = {
	revision: Revision,
	inputs: opt(Bindings),
	event: opt(str({ max: MAX_TEXT })),
	requestId: opt(str({ min: 1, max: 100 })),
};
export const Launch = obj(LaunchFields);
export type Launch = Static<typeof Launch>;
export const Started = obj({ run: RunId });
export const Switch = obj({ revision: Revision, enabled: bool() });
export const Activated = obj({ token: nullable(str()), generation: Generation });

const WorkflowKindV1 = workflowsPlugin.thing("workflow", {
	version: 1,
	make: { atLeast: editor },
	input: Make,
	state: { saved: Saved, history: History },
	methods: {
		save: method(Save, Revision),
		runNow: method(Launch, Started),
		chat: method(Launch, Started),
		cancel: method(Started),
		result: method(Started, nullable(Run)),
		automate: method(Switch, Activated),
	},
	ticks: {
		read: { label: messages.message("read"), gives: ["saved", "history", "result"], atLeast: viewer },
		run: { label: messages.message("run"), gives: ["read", "runNow", "chat", "cancel"], atLeast: participant },
		edit: { label: messages.message("edit"), gives: ["read", "run", "save"], atLeast: editor },
		manage: { label: messages.message("automate"), for: "people", gives: ["read", "run", "edit", "automate"] },
	},
	summary: WorkflowSummary,
});
/** Version 2 adds the caller's agent sessions, for the runs in their history. */
export const WorkflowKind = WorkflowKindV1.evolve((e) =>
	e
		.addState("sessions", arr(StepSession, { max: HISTORY_LIMIT * MAX_NODES }))
		.changeTick("read", { gives: ["saved", "history", "result", "sessions"] }),
);
export type WorkflowId = IdOf<typeof WorkflowKind>;
export const WorkflowId = str<WorkflowId>();
export const WorkflowView = workflowsPlugin.view("editor");
export const WorkflowsApp = workflowsPlugin.view("app");
export const EveryWorkflow = workflowsPlugin.selection("workflows", {
	kinds: [WorkflowKind],
	depth: "everything",
	sort: [{ by: "summary", field: "updatedAt", dir: "desc" }],
});
