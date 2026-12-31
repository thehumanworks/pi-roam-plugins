import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SubagentToolsKind } from "@earendil-works/pi-roam/v1/subagents";
import { owner, type TestHarness } from "@earendil-works/pi-roam/v1/testing";
import {
	type FauxResponseFactory,
	fauxToolCall,
	fauxAssistantMessage as say,
	type TranscriptContext,
} from "@earendil-works/pi-roam/v1/worker";
import { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type { Report } from "../core/types.ts";
import { withRoam } from "./roam-fixture.ts";

function call(name: string, args: Parameters<typeof fauxToolCall>[1]) {
	return say(fauxToolCall(name, args), { stopReason: "toolUse" });
}

function result(h: TestHarness, tool: string) {
	const last = h.results().at(-1);
	assert.equal(last?.tool, tool, JSON.stringify(h.results()));
	assert.ok(last && !last.isError, last?.text);
	return JSON.parse(last.text);
}

function pendingRequest() {
	const started = Promise.withResolvers<AbortSignal>();
	const respond: FauxResponseFactory = async (_, options) => {
		const signal = options!.signal!;
		started.resolve(signal);
		await new Promise<void>((done) => signal.addEventListener("abort", () => done(), { once: true }));
		return say("discarded");
	};
	return { started: started.promise, respond };
}

test("Roam resumes an interrupted handoff with native subagents, scoped tools and a shared board", () =>
	withRoam(async (h, server) => {
		const pending = pendingRequest();
		const requests: TranscriptContext[] = [];
		h.respond([
			call("swarm_start", {
				goal: "Investigate",
				shared: true,
				workers: [
					{ name: "research", task: "Find the number" },
					{ name: "review", task: "Review the evidence", after: ["research"] },
				],
			}),
			call("swarm_board", { text: "Reference A" }),
			pending.respond,
			say("The number is 42"),
			(request) => {
				requests.push(request);
				return call("swarm_board", {});
			},
			(request) => {
				requests.push(request);
				return say("Verified");
			},
			say("Summary"),
		]);
		const { name, person } = await owner(server, ctx);
		const before = await h.harness(ctx);
		const id = await before.submit(
			undefined,
			{ text: "Delegate", requestId: "handoff", author: { kind: "person", name, person } },
			ctx,
		);
		// Interrupt the first worker after it posted but before its answer. Both its
		// input and the calling tool are live at shutdown.
		const interrupted = await pending.started;
		await h.restart(ctx);
		assert.ok(interrupted.aborted);
		const { durable } = await h.harness(ctx);
		const submission = await durable.submission(id, ctx);
		assert.ok(submission);
		assert.equal((await submission.wait(ctx)).status, "done");
		const report: Report = result(h, "swarm_start");
		assert.equal(report.status, "succeeded", JSON.stringify(report));
		assert.deepEqual(
			report.workers.map((w) => w.answer),
			["The number is 42", "Verified"],
		);
		assert.deepEqual(report.notes, [{ author: "research", text: "Reference A" }]);
		assert.match(JSON.stringify(requests[0]?.messages), /The number is 42/);
		assert.match(JSON.stringify(requests[1]?.messages.at(-1)), /Reference A/);
		const settings = (await h.host.registry(SessionSettings, ctx)).value;
		assert.ok(settings?.known);

		for (const worker of report.workers) {
			assert.ok(worker.conversation);
			assert.ok(settings.conversations.get(conversationKey(worker.conversation))?.name?.endsWith(worker.name));
			const conversation = await durable.conversation(worker.conversation, ctx);
			assert.ok(conversation);
			const tools = (await conversation.agent(ctx)).tools.map((t) => t.name);
			assert.deepEqual(
				tools.filter((n) => n.startsWith("swarm_")),
				["swarm_board"],
			);
		}
		await durable.waitForIdle(ctx);
		h.respond([call("swarm_status", {}), call("swarm_wait", { id: report.id }), say("Done")]);
		assert.equal((await h.ask("Inspect", ctx)).status, "done");
		assert.deepEqual(JSON.parse(h.results().at(-2)!.text), [report]);
		assert.deepEqual(result(h, "swarm_wait"), report);
	}));

test("Roam honors a closer disabled subagent switch without replacing native tools", () =>
	withRoam(async (h, server) => {
		const open = await h.harness(ctx);
		const root = await open.durable.root(ctx);
		const names = async () => {
			await open.ready(ctx);
			return (await root.agent(ctx)).callable.map((t) => t.name);
		};
		const before = await names();
		assert.ok(before.includes("swarm_start"));
		assert.ok(before.includes("pi__subagents__tools__spawn"));
		h.respond([call("swarm_board", { text: "From lead" }), say("Refused")]);
		assert.equal((await h.ask("Post as lead", ctx)).status, "done");
		assert.equal(h.results().at(-1)?.isError, true);
		assert.match(h.results().at(-1)!.text, /active workers/);
		const by = { kind: "person", person: (await owner(server, ctx)).person } as const;
		const { thing } = await server.host.root(
			async (call) =>
				makeThing(
					await call.get(Things, {}),
					SubagentToolsKind,
					{ workspace: h.workspace, by, name: "Off", input: { enabled: false } },
					call,
				),
			ctx,
		);
		await h.held(thing, (held) => held.granted.has("use"), ctx);
		const after = await names();
		assert.ok(!after.some((n) => n.startsWith("swarm_")));
		assert.ok(!after.includes("pi__subagents__tools__spawn"));
	}));

test("Roam can cancel a detached swarm while its worker is generating", () =>
	withRoam(async (h) => {
		const pending = pendingRequest();
		const next: FauxResponseFactory = (request, options, state, model) => {
			if (request.messages.at(-1)?.role === "toolResult") return say("Started");
			return pending.respond(request, options, state, model);
		};
		h.respond([
			call("swarm_start", { goal: "Check", workers: [{ name: "one", task: "Check source" }], wait: false }),
			next,
			next,
		]);
		assert.equal((await h.ask("Start", ctx)).status, "done");
		const report: Report = result(h, "swarm_start");
		assert.equal(report.status, "running");
		const signal = await pending.started;
		assert.equal(signal.aborted, false);
		h.respond([call("swarm_cancel", { id: report.id }), say("Done")]);
		assert.equal((await h.ask("Stop", ctx)).status, "done");
		const stopped: Report = result(h, "swarm_cancel");
		assert.equal(signal.aborted, true);
		assert.equal(stopped.status, "cancelled");
		assert.equal(stopped.workers[0]?.status, "cancelled");
	}));
