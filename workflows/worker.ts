import {
	agentTool,
	arr,
	defineFacet,
	EpochMs,
	int,
	invalid,
	nullable,
	obj,
	oneOf,
	opt,
	str,
	until,
	Workspace,
	WorkspaceId,
	withAbortSignal,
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
import { serveAgent } from "./agent.worker.ts";
import {
	Graph,
	LaunchFields,
	MAX_NODES,
	MAX_RESULT,
	Mode,
	NodeId,
	Phase,
	Revision,
	type Run,
	RunId,
	Saved,
	Started,
	StepReport,
	WorkflowId,
	WorkflowKind,
} from "./contract.ts";
import { example } from "./examples.ts";
import { byteLength, trigger } from "./graph.ts";

const FROM = `\`workflow\` from ${agentTool(Workspace.name, "things")} or a make's answer`;
const GRAPH_RULES =
	"Use a version: 1 graph with nodes and edges ({ from, to } by ID). IDs are unique and match /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/. " +
	"Use exactly one trigger. Unwired drafts may be saved; cycles and invalid wires may not. For a run, include at least one output. " +
	"A text, file or image input connects only from the trigger. An agent takes one or more inputs from the trigger, input steps or other agents. " +
	'Set prompt: "" to use connected text, file contents, agent replies or a direct chat/webhook message as the prompt. ' +
	"One value passes through verbatim. With multiple values or explicit instructions, Pi sends instructions first, then values labelled by step ID in ID order. " +
	"Images feed agents only. An output takes exactly one source: the trigger, an agent, text or a file. JSON outputs may select a value by RFC 6901 pointer, e.g. /items/0/name.";
const EXAMPLE =
	'Example graph: {"version":1,"nodes":[{"id":"start","label":"Start","kind":"trigger","mode":"chat"},' +
	'{"id":"out","label":"Result","kind":"output","format":"text"}],"edges":[{"from":"start","to":"out"}]}.';
const BINDINGS =
	"The event is required in chat mode and goes to a directly connected agent or output. A text input uses its supplied " +
	"binding or its saved text, never the event. Supply file and image bindings at run time, by the input node ID.";
const NAME = str({ min: 1, max: 200 });
const RUN_SUMMARY_FIELDS = {
	run: RunId,
	revision: Revision,
	source: Mode,
	state: Phase,
	startedAt: EpochMs,
	finishedAt: EpochMs,
	error: opt(str({ max: 500 })),
};
const RunSummary = obj(RUN_SUMMARY_FIELDS);
const RunDetail = obj({
	...RUN_SUMMARY_FIELDS,
	steps: arr(StepReport, { max: MAX_NODES }),
	omittedResults: arr(NodeId, { max: MAX_NODES }),
});
/** Budget encoded result values, including their JSON escaping. Never cut a JSON result in the middle. */
const RESULT_BUDGET = 12 * 1024;
// Use UTF-16 offsets so callers can also compare against a JavaScript string's length.
const Offset = int({ min: 0, max: MAX_RESULT });
const OutputPage = obj({
	step: NodeId,
	format: oneOf("text", "json"),
	text: str({ max: MAX_RESULT }),
	offset: Offset,
	totalLength: Offset,
	nextOffset: nullable(Offset),
});

export default defineFacet((host, self) => {
	serveAgent(host);
	thingTools(self, WorkflowKind, {
		description:
			"Visual workflows: create, read, edit, test, inspect or copy definitions for people. No unattended activation or access changes.",
		tools: ({ here }) => [make(here), read(), save(), run(), result(), output(), cancel(), share()],
	});
});

function make(here: SessionObjects["here"]) {
	return defineTool({
		name: "make",
		description:
			`Creates a workflow in this session or a workspace where you may make one (${WORKSPACE_FROM}). ` +
			`Omit graph for a simple text pass-through. Import a copy by supplying graph from share. ${GRAPH_RULES} ${EXAMPLE} ${MAKER_NOTE}`,
		parameters: obj({ workspace: opt(WorkspaceId), name: NAME, graph: opt(Graph) }),
		structuredOutputSchema: obj({ workflow: WorkflowId }),
		execute: async ({ workspace, name, graph }, _api, context) =>
			answered({
				workflow: await chord(
					(ctx) =>
						makeAsAgents(
							here,
							workspace,
							WorkflowKind,
							{ name, input: { graph: graph ?? example("basic") } },
							ctx,
						),
					context,
				),
			}),
	});
}

function read() {
	return defineTool({
		name: "read",
		description: `Reads the saved graph, revision, activation and latest visible run summary (${FROM}). Use result to inspect its steps.`,
		parameters: obj({ workflow: WorkflowId }),
		structuredOutputSchema: obj({ name: NAME, saved: Saved, latest: nullable(RunSummary) }),
		replay: "safe",
		execute: async ({ workflow }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const held = await getThingWith(WorkflowKind, workflow, "read", ctx);
					const latest = held.history.value[0];
					return { name: held.name.value, saved: held.saved.value, latest: latest ? summarize(latest) : null };
				}, context),
			),
	});
}

function save() {
	return defineTool({
		name: "save",
		description:
			`Replaces the definition (${FROM}) at the revision from read. If stale, read the current graph and reconcile changes before saving again. ` +
			`Answers the new revision and turns off unattended runs. Only a person can turn them back on. ${GRAPH_RULES}`,
		parameters: obj({ workflow: WorkflowId, revision: Revision, graph: Graph }),
		structuredOutputSchema: obj({ revision: Revision }),
		execute: async ({ workflow, ...args }, _api, context) =>
			answered({
				revision: await chord(
					async (ctx) => (await getThingWith(WorkflowKind, workflow, "edit", ctx)).save(args, ctx),
					context,
				),
			}),
	});
}

function run() {
	return defineTool({
		name: "run",
		description:
			`Tests a saved revision (${FROM}) once; this does not turn on a schedule or webhook. ${BINDINGS} ` +
			"Reuse the same requestId only when retrying the same launch. Returns { run }; use result to see what happened.",
		parameters: obj({ workflow: WorkflowId, ...LaunchFields }),
		structuredOutputSchema: Started,
		execute: async ({ workflow, ...args }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const held = await getThingWith(WorkflowKind, workflow, "run", ctx);
					if (trigger(held.saved.value.graph)?.mode !== "chat") return held.runNow(args, ctx);
					if (args.event === undefined) throw invalid("args", "Give the chat workflow the message as event.");
					return held.chat(args, ctx);
				}, context),
			),
	});
}

function result() {
	return defineTool({
		name: "result",
		description:
			`Inspects a retained run (${FROM}, run ID from run or read), even if it is no longer in recent history. ` +
			"Optional wait is seconds (0–15) for an active run to finish. Returns its current state on timeout and null if no visible run has that ID. " +
			"Use output with a step ID from omittedResults to read a value that did not fit.",
		parameters: obj({ workflow: WorkflowId, run: RunId, wait: opt(int({ min: 0, max: 15 })) }),
		structuredOutputSchema: obj({ result: nullable(RunDetail) }),
		replay: "safe",
		execute: async ({ workflow, run, wait = 0 }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const read = await getThingWith(WorkflowKind, workflow, "read", ctx);
					const { history } = read;
					const matching = (runs: readonly Run[]) => runs.find((one) => one.run === run);
					let found = matching(history.value);
					let seenInHistory = found !== undefined;
					// The history window is shorter than retention. The lookup uses the same caller as this hold.
					found ??= (await read.result({ run }, ctx)) ?? undefined;
					if (wait > 0 && found?.state === "running") {
						const deadline = AbortSignal.timeout(wait * 1_000);
						try {
							found = matching(
								await until(
									history,
									(runs) => {
										const match = matching(runs);
										// An active run may appear after the point lookup. If a known row leaves, look it up again.
										if (match === undefined) return seenInHistory;
										seenInHistory = true;
										return match.state !== "running";
									},
									withAbortSignal(deadline, ctx),
								),
							);
						} catch (error) {
							if (!deadline.aborted || error !== deadline.reason || ctx.abortSignal?.aborted) throw error;
							found = matching(history.value);
						}
						found ??= (await read.result({ run }, ctx)) ?? undefined;
					}
					return { result: found ? detail(found) : null };
				}, context),
			),
	});
}

function output() {
	return defineTool({
		name: "output",
		description:
			`Reads one completed output step from a retained run (${FROM}; run and step IDs from result). ` +
			"Starts at UTF-16 offset 0 by default. Append each page's text verbatim, calling again with nextOffset until it is null. " +
			"For format json, parse only the joined text, since a page can end inside JSON syntax. Returns null if no visible output matches.",
		parameters: obj({ workflow: WorkflowId, run: RunId, step: NodeId, offset: opt(Offset) }),
		structuredOutputSchema: obj({ output: nullable(OutputPage) }),
		replay: "safe",
		execute: async ({ workflow, run, step, offset = 0 }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const read = await getThingWith(WorkflowKind, workflow, "read", ctx);
					const retained = await read.result({ run }, ctx);
					const report = retained?.steps.find((one) => one.id === step && one.kind === "output");
					if (report?.state !== "succeeded" || report.result === undefined) return { output: null };
					return { output: { step, format: report.format ?? "text", ...pageOf(report.result, offset) } };
				}, context),
			),
	});
}

function splitsPair(text: string, offset: number): boolean {
	const high = text.charCodeAt(offset - 1);
	const low = text.charCodeAt(offset);
	return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

function pageOf(text: string, offset: number) {
	if (offset > text.length || splitsPair(text, offset))
		throw invalid("args", "Use a UTF-16 offset at a character boundary within the output, such as nextOffset.");
	const boundary = (at: number) => (splitsPair(text, at) ? at - 1 : at);
	let low = offset;
	let high = text.length;
	// Test only complete code points. Their encoded JSON size grows monotonically as the page gets longer.
	while (low < high) {
		const at = Math.ceil((low + high) / 2);
		if (byteLength(JSON.stringify(text.slice(offset, boundary(at)))) <= RESULT_BUDGET) low = at;
		else high = at - 1;
	}
	const end = boundary(low);
	return {
		text: text.slice(offset, end),
		offset,
		totalLength: text.length,
		nextOffset: end === text.length ? null : end,
	};
}

function summarize({ run, revision, source, state, startedAt, finishedAt, error }: Run) {
	return { run, revision, source, state, startedAt, finishedAt, ...(error === undefined ? {} : { error }) };
}

function detail(found: Run) {
	let bytes = RESULT_BUDGET;
	const omitted = new Set<string>();
	// Prefer final outputs over values from intermediate steps; keep the trace in execution order.
	for (const step of [
		...found.steps.filter((s) => s.kind === "output"),
		...found.steps.filter((s) => s.kind !== "output"),
	]) {
		if (step.result === undefined) continue;
		const size = byteLength(JSON.stringify(step.result));
		if (size > bytes) omitted.add(step.id);
		else bytes -= size;
	}
	return {
		...found,
		steps: found.steps.map(({ result, ...step }) =>
			result === undefined || omitted.has(step.id) ? step : { ...step, result },
		),
		omittedResults: [...omitted],
	};
}

function cancel() {
	return defineTool({
		name: "cancel",
		description: `Stops a run you may cancel (${FROM}, run ID from run or read). Does not change the saved graph or activation.`,
		parameters: obj({ workflow: WorkflowId, run: RunId }),
		structuredOutputSchema: obj({}),
		execute: async ({ workflow, run }, _api, context) => {
			await chord(
				async (ctx) => (await getThingWith(WorkflowKind, workflow, "run", ctx)).cancel({ run }, ctx),
				context,
			);
			return answered({});
		},
	});
}

function share() {
	return defineTool({
		name: "share",
		description:
			`Exports only the name and saved versioned graph (${FROM}) for reuse. Review prompts and defaults before sending it. ` +
			"The recipient can pass this JSON to make, optionally with a workspace. Does not change access or include any runs, runtime inputs or activation.",
		parameters: obj({ workflow: WorkflowId }),
		structuredOutputSchema: obj({ name: NAME, graph: Graph }),
		replay: "safe",
		execute: async ({ workflow }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const held = await getThingWith(WorkflowKind, workflow, "read", ctx);
					return { name: held.name.value, graph: held.saved.value.graph };
				}, context),
			),
	});
}
