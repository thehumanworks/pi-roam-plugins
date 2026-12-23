import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	sessionOf,
	until,
	uuidv7,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { HISTORY_LIMIT, type WorkflowId, WorkflowKind } from "../contract.ts";
import { example } from "../examples.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const chatGraph = {
	version: 1,
	nodes: [
		{ id: "start", label: "Message", kind: "trigger", mode: "chat" },
		{ id: "out", label: "Result", kind: "output", format: "text" },
	],
	edges: [{ from: "start", to: "out" }],
};
let t: TestServer;
let h: TestHarness;
let second: TestHarness | undefined;

beforeEach(async () => {
	second = undefined;
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(t, { plugins: [ROOT] }, context);
});

afterEach(async () => {
	try {
		await second?.close(context);
	} finally {
		try {
			await h?.close(context);
		} finally {
			await t?.close(context);
		}
	}
});

/** Run a script through the installed tool declarations and their real worker principal. */
async function script(code: string, worker = h) {
	worker.respond([
		fauxAssistantMessage(
			[fauxToolCall("codemode", { code: `const T = "nothumanwork__workflows__workflow__"; ${code}` })],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await worker.ask("Use the workflow tools.", context)).status, "done");
	const result = worker.results()[0];
	assert.ok(result, "code mode returned a result");
	assert.equal(result.isError, false, result.text);
	return JSON.parse(result.text.slice(result.text.indexOf("{")));
}

it("makes a default, saves a draft at the expected revision, and exports only a reusable definition", async () => {
	const { before, saved, stale, unwired, badId, shared, copy } = await script(`
		const { workflow } = await tools[T + "make"]({ name: "Example" });
		const before = await tools[T + "read"]({ workflow });
		const graph = { ...before.saved.graph, edges: [] };
		const saved = await tools[T + "save"]({ workflow, revision: 1, graph });
		const stale = await tools[T + "save"]({ workflow, revision: 1, graph }).catch(String);
		const unwired = await tools[T + "run"]({ workflow, revision: saved.revision }).catch(String);
		const badId = await tools[T + "save"]({ workflow, revision: saved.revision,
			graph: { ...graph, nodes: [{ ...graph.nodes[0], id: "1 invalid" }, ...graph.nodes.slice(1)] } }).catch(String);
		const shared = await tools[T + "share"]({ workflow });
		const made = await tools[T + "make"](shared);
		return { before, saved, stale, unwired, badId, shared, copy: await tools[T + "read"](made) };
	`);
	assert.equal(before.name, "Example");
	assert.deepEqual(before.saved.graph, example("basic"));
	assert.equal(before.saved.revision, 1);
	assert.equal(before.saved.enabled, false);
	assert.equal(before.latest, null);
	assert.deepEqual(saved, { revision: 2 });
	assert.match(stale, /revision|changed|stale/i);
	assert.match(unwired, /connect|input/i);
	assert.match(badId, /ID|letter/i);
	assert.deepEqual(shared, { name: "Example", graph: { ...example("basic"), edges: [] } });
	assert.deepEqual(copy.saved.graph, shared.graph);
	assert.equal(copy.saved.revision, 1);
	assert.equal(copy.latest, null);
});

it("runs saved text bindings and chat events through different launch paths and bounds inspection", async () => {
	const { manual, repeated, summary, chat, small, missing, large, unknown } = await script(`
		const base = await tools[T + "make"]({ name: "Text" });
		const args = { ...base, revision: 1, requestId: "text-once", event: "not the binding", inputs: [{ id: "input", type: "text", text: "bound" }] };
		const run = await tools[T + "run"](args);
		const repeated = await tools[T + "run"](args);
		const manual = await tools[T + "result"]({ ...base, ...run, wait: 10 });
		const summary = (await tools[T + "read"](base)).latest;
		const message = await tools[T + "make"]({ name: "Chat", graph: ${JSON.stringify(chatGraph)} });
		const missing = await tools[T + "run"]({ ...message, revision: 1 }).catch(String);
		const launch = await tools[T + "run"]({ ...message, revision: 1, event: "chat event" });
		const chat = await tools[T + "result"]({ ...message, ...launch, wait: 10 });
		const small = await tools[T + "output"]({ ...message, ...launch, step: "out" });
		const big = await tools[T + "run"]({ ...message, revision: 1, event: "a".repeat(13000) });
		const large = await tools[T + "result"]({ ...message, ...big, wait: 10 });
		const unknown = await tools[T + "result"]({ ...message, run: "unknown", wait: 10 });
		return { manual, repeated, summary, chat, small, missing, large, unknown };
	`);
	assert.equal(manual.result.state, "succeeded");
	assert.equal(repeated.run, manual.result.run);
	assert.equal(manual.result.source, "manual");
	assert.equal(manual.result.steps.find((step: { id: string }) => step.id === "result")?.result, "bound");
	assert.equal(summary.run, manual.result.run);
	assert.equal(summary.revision, 1);
	assert.equal(summary.steps, undefined);
	assert.match(missing, /message|event/i);
	assert.equal(chat.result.state, "succeeded");
	assert.equal(chat.result.source, "chat");
	assert.equal(chat.result.steps.find((step: { id: string }) => step.id === "out")?.result, "chat event");
	assert.deepEqual(small.output, {
		step: "out",
		format: "text",
		text: "chat event",
		offset: 0,
		totalLength: 10,
		nextOffset: null,
	});
	assert.equal(large.result.state, "succeeded");
	assert.deepEqual(large.result.omittedResults, ["out"]);
	assert.equal(large.result.steps.find((step: { id: string }) => step.id === "out")?.result, undefined);
	assert.deepEqual(unknown, { result: null });
});

it("round-trips paged escaped JSON text and keeps Unicode pairs together", async () => {
	const { omitted, pages, checked, invalid, beyond, missingStep } = await script(`
		const graph = ${JSON.stringify(chatGraph)};
		graph.nodes[1].format = "json";
		const base = await tools[T + "make"]({ name: "Paged JSON", graph });
		const value = "🙂".repeat(4_000) + JSON.stringify({ newline: "\\n", quote: '"', backslash: "\\\\" }).repeat(300);
		const event = JSON.stringify(value);
		const key = { ...base, ...await tools[T + "run"]({ ...base, revision: 1, event }) };
		const { result } = await tools[T + "result"]({ ...key, wait: 10 });
		const request = { ...key, step: "out" };
		let text = "", offset = 0;
		const pages = [];
		for (let i = 0; i < 10; i++) {
			const { output } = await tools[T + "output"]({ ...request, offset });
			if (!output) throw new Error("Missing page at " + offset);
			text += output.text;
			pages.push({ offset: output.offset, length: output.text.length, next: output.nextOffset,
				format: output.format, total: output.totalLength, wellFormed: output.text.isWellFormed() });
			if (output.nextOffset === null) break;
			if (output.nextOffset <= offset) throw new Error("Output did not advance");
			offset = output.nextOffset;
		}
		const invalid = await tools[T + "output"]({ ...request, offset: 2 }).catch(String);
		const beyond = await tools[T + "output"]({ ...request, offset: event.length + 1 }).catch(String);
		const missingStep = await tools[T + "output"]({ ...key, step: "start" });
		return { omitted: result.omittedResults, pages, checked: text === event && JSON.parse(text) === value,
			invalid, beyond, missingStep };
	`);
	assert.deepEqual(omitted, ["out"]);
	assert.ok(pages.length > 1);
	assert.equal(pages[0].offset, 0);
	assert.equal(pages.at(-1).next, null);
	assert.equal(pages.at(-1).offset + pages.at(-1).length, pages[0].total);
	for (const [i, page] of pages.entries()) {
		assert.equal(page.format, "json");
		assert.equal(page.wellFormed, true);
		assert.equal(page.total, pages[0].total);
		if (i > 0) assert.equal(page.offset, pages[i - 1].next);
	}
	assert.equal(checked, true);
	assert.match(invalid, /offset.*character boundary/i);
	assert.match(beyond, /offset.*within the output/i);
	assert.deepEqual(missingStep, { output: null });
});

it("replays the first request and retrieves its result after it leaves recent history", async () => {
	const { runs, repeated, retained, recovered, latest } = await script(`
		const base = await tools[T + "make"]({ name: "Retention" });
		const args = (i) => ({ ...base, revision: 1, requestId: "request-" + i, inputs: [{ id: "input", type: "text", text: "value " + i }] });
		const runs = [];
		for (let i = 0; i <= ${HISTORY_LIMIT}; i++) {
			const { run } = await tools[T + "run"](args(i));
			const { result } = await tools[T + "result"]({ ...base, run, wait: 10 });
			if (result?.state !== "succeeded") throw new Error("Run " + i + " did not succeed: " + JSON.stringify(result));
			runs.push(run);
		}
		const repeated = await tools[T + "run"](args(0));
		const retained = await tools[T + "result"]({ ...base, ...repeated, wait: 10 });
		const recovered = await tools[T + "output"]({ ...base, ...repeated, step: "result" });
		const latest = (await tools[T + "read"](base)).latest;
		return { runs, repeated, retained, recovered, latest };
	`);
	assert.equal(new Set(runs).size, HISTORY_LIMIT + 1);
	assert.deepEqual(repeated, { run: runs[0] });
	assert.equal(latest.run, runs.at(-1), "retry did not start a new run");
	assert.equal(retained.result.run, runs[0]);
	assert.equal(retained.result.state, "succeeded");
	assert.equal(retained.result.steps.find((step: { id: string }) => step.id === "result")?.result, "value 0");
	assert.equal(recovered.output.text, "value 0");
});

it("runs an agent step saved by code mode through a real session worker and its scripted model provider", async () => {
	const admin = await owner(t, context);
	const workspace = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const modelAnswer = "Only the workflow model returned this.";
	const provider = await testModelProvider(
		t,
		{ workspace, by: admin, name: "Workflow step provider", script: [JSON.stringify({ answer: modelAnswer })] },
		context,
	);
	const graph = {
		version: 1,
		nodes: [
			{ kind: "trigger", mode: "manual", id: "start", label: "Start" },
			{ kind: "input", id: "task", label: "Task", type: "text", text: "Return the configured JSON answer." },
			{
				kind: "agent",
				id: "model",
				label: "Test model",
				prompt: "",
				model: { provider, model: ids.model("faux-1"), thinking: "off" },
			},
			{ kind: "output", id: "out", label: "Answer", format: "json", pointer: "/answer" },
		],
		edges: [
			{ from: "start", to: "task" },
			{ from: "task", to: "model" },
			{ from: "model", to: "out" },
		],
	};
	const code = `
		const T = "nothumanwork__workflows__workflow__";
		const base = await tools[T + "make"]({ name: "Model workflow" });
		const saved = await tools[T + "save"]({ ...base, revision: 1, graph: ${JSON.stringify(graph)} });
		const empty = await tools[T + "run"]({ ...base, ...saved, inputs:[{id:"task",type:"text",text:"  "}] }).catch(String);
		const previous = (await tools[T + "read"](base)).latest;
		const key = { ...base, ...await tools[T + "run"]({ ...base, ...saved }) };
		const { result } = await tools[T + "result"]({ ...key, wait: 15 });
		const { output } = await tools[T + "output"]({ ...key, step: "out" });
		return { result, output, empty, previous };
	`;
	const driver = await testModelProvider(
		t,
		{ workspace, by: admin, name: "Tool-driving provider", script: [callAnswer("codemode", { code }), "Done."] },
		context,
	);
	const session = await t.host.root(async (ctx) => {
		const { workspace: created } = await makeWorkspace(
			await ctx.get(Things, {}),
			SessionWorkspace,
			{
				workspace,
				name: "Real workflow test session",
				input: {
					model: { provider: driver, model: ids.model("faux-1"), thinking: "off" },
					location: null,
					shared: false,
				},
				by: { kind: "person", person: admin.person },
			},
			ctx,
		);
		return sessionOf(created);
	}, context);
	const transcript = await (await t.client(admin, context)).root(async (ctx) => {
		const feed = await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN });
		const send = withTicks(feed, "send");
		const read = withTicks(feed, "read");
		assert.ok(send && read);
		await send.submit({ parts: ["Build and run the test workflow."], requestId: uuidv7(), whenBusy: "steer" }, ctx);
		const hasToolResult = (entry: EntryRecord) =>
			entry.model?.some((message) => message.role === "toolResult" && message.toolName === "codemode") ?? false;
		await until(
			read.view,
			(value) => (value as ConversationView | null)?.entries.some(hasToolResult) ?? false,
			within("workflow tool result", ctx),
		);
		const { items } = await read.entries({ limit: 20 }, ctx);
		return (items as EntryRecord[]).find(hasToolResult)?.model?.find((message) => message.role === "toolResult");
	}, context);
	assert.ok(transcript?.role === "toolResult");
	const text = transcript.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
	assert.equal(transcript.isError, false, text);
	const { result, output, empty, previous } = JSON.parse(text.slice(text.indexOf("{")));
	assert.match(empty, /prompt.*empty/i);
	assert.equal(previous, null, "a rejected empty prompt leaves no run");
	assert.equal(result?.state, "succeeded", text);
	assert.equal(result.revision, 2);
	assert.equal(result.steps.find((step: { id: string }) => step.id === "model")?.state, "succeeded");
	assert.equal(output.format, "json");
	assert.equal(JSON.parse(output.text), modelAnswer);
	assert.equal(output.nextOffset, null);
});

it("allows an explicitly shared viewer to copy the graph but not see another agent's runs or use run methods", async () => {
	const { workflow, run, result } = await script(`
		const w = await tools[T + "make"]({ name: "Shared" });
		const started = await tools[T + "run"]({ ...w, revision: 1, inputs: [{ id: "input", type: "text", text: "private value" }] });
		return { ...w, ...started, result: await tools[T + "result"]({ ...w, ...started, wait: 10 }) };
	`);
	assert.equal(result.result.state, "succeeded");
	second = await testHarness(t, { plugins: [ROOT] }, context);
	const recipient = second;
	const client = await t.client(await owner(t, context), context);
	await client.root(async (ctx) => {
		const share = withTicks(await ctx.get(Workspace, { workspace: h.workspace }), "share");
		assert.ok(share);
		await share.setRole(
			{ thing: workflow as WorkflowId, party: { kind: "agent", session: recipient.session }, role: "viewer" },
			ctx,
		);
	}, context);
	const seen = await script(
		`
		const workflow = ${JSON.stringify(workflow)}, run = ${JSON.stringify(run)};
		const read = await tools[T + "read"]({ workflow });
		const copy = await tools[T + "share"]({ workflow });
		const trace = await tools[T + "result"]({ workflow, run });
		const output = await tools[T + "output"]({ workflow, run, step: "result" });
		const missingOutput = await tools[T + "output"]({ workflow, run: "not-a-run", step: "result" });
		const launch = await tools[T + "run"]({ workflow, revision: 1 }).catch(String);
		const cancel = await tools[T + "cancel"]({ workflow, run }).catch(String);
		const save = await tools[T + "save"]({ workflow, revision: read.saved.revision, graph: copy.graph }).catch(String);
		return { read, copy, trace, output, missingOutput, launch, cancel, save };
	`,
		recipient,
	);
	assert.equal(seen.read.latest, null);
	assert.deepEqual(seen.copy, { name: "Shared", graph: example("basic") });
	assert.deepEqual(seen.trace, { result: null });
	assert.deepEqual(seen.output, { output: null });
	assert.deepEqual(seen.output, seen.missingOutput);
	assert.match(seen.launch, /not run/);
	assert.match(seen.cancel, /not run/);
	assert.match(seen.save, /not edit/);
	assert.doesNotMatch(JSON.stringify(seen), /private value/);
});

it("runs a Global workflow through an authorized child session, without borrowing its creator's identity", async () => {
	const admin = await owner(t, context);
	const { workflow, workspace } = await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const workspace = await things.pi({}, ctx);
		return {
			workspace,
			workflow: (
				await makeThing(
					things,
					WorkflowKind,
					{
						workspace,
						name: "From above",
						by: { kind: "person", person: admin.person },
						input: { graph: example("basic") },
					},
					ctx,
				)
			).thing,
		};
	}, context);
	const client = await t.client(admin, context);
	await client.root(async (ctx) => {
		const hold = await ctx.get(Workspace, { workspace: h.workspace });
		const hide = withTicks(hold, "hide"),
			share = withTicks(hold, "share");
		assert.ok(hide && share);
		await hide.hideThing({ thing: workflow, shown: true }, ctx);
		await share.setRole({ thing: workflow, party: { kind: "agent", session: h.session }, role: "participant" }, ctx);
	}, context);
	const result = await script(`
 const workflow=${JSON.stringify(workflow)};
 const launch=await tools[T+"run"]({workflow,revision:1});
 return await tools[T+"result"]({workflow,...launch,wait:5});
 `);
	assert.equal(result.result.state, "succeeded", JSON.stringify(result));
	assert.equal(result.result.steps.at(-1).result, "Hello, Pi!");
	await client.root(async (ctx) => {
		const read = withTicks(await ctx.get(WorkflowKind.contract, { workspace, thing: workflow }), "read");
		assert.deepEqual(read?.history.value, []);
	}, context);
});
