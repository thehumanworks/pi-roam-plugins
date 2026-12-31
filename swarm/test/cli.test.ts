import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage as answer, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import type { Report } from "../core/types.ts";
import swarm from "../index.ts";

function fakePi(file?: string, sessionId = "original") {
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const messages: string[] = [];
	const calls: string[] = [];
	const origins: string[] = [];
	const active = ["read"];
	const ctx = {
		model: faux.getModel(),
		thinkingLevel: "medium",
		scopedModels: [{ model: { provider: "other", id: "cycling-only" } }],
		modelRegistry: { find: models.getModel.bind(models), streamSimple: models.streamSimple.bind(models) },
		sessionManager: { getSessionFile: () => file, getSessionId: () => sessionId, getLeafId: () => "leaf" },
		cwd: process.cwd(),
		getSystemPrompt: () => "Project instructions",
		tools: ["read", "bash"].map((name) => ({ name, description: name, parameters: { type: "object" } })),
		executeTool: async (name: string) => {
			calls.push(name);
			return { result: { content: [{ type: "text", text: "nested result" }] }, isError: false };
		},
		ui: { notify: (msg: string) => messages.push(msg) },
	} as unknown as ExtensionToolContext;
	type Handler = (event: unknown, ctx: ExtensionToolContext) => Promise<void>;
	type Tool = {
		name: string;
		execute: (
			id: string,
			args: unknown,
			signal: AbortSignal | undefined,
			update: undefined,
			ctx: ExtensionToolContext,
		) => Promise<{ details: Report }>;
	};
	const tools = new Map<string, Tool>();
	const events = new Map<string, Handler[]>();
	async function emit(name: string, event = {}) {
		for (const handler of events.get(name)!) await handler(event, ctx);
	}
	let command: Handler;
	swarm({
		registerTool: (tool: Tool) => tools.set(tool.name, tool),
		registerCommand: (_name: string, options: { handler: Handler }) => {
			command = options.handler;
		},
		on: (name: string, handler: Handler) => events.set(name, [...(events.get(name) ?? []), handler]),
		getActiveTools: () => active,
		getAllTools: () => ctx.tools,
		sendUserMessage: (text: string) => messages.push(text),
	} as unknown as ExtensionAPI);
	let count = 0;
	return {
		faux,
		messages,
		calls,
		origins,
		active,
		command: (text: string) => command(text, ctx),
		open: () => emit("session_start"),
		message: () => emit("message_end", { message: { role: "user" } }),
		close: () => emit("session_shutdown"),
		async call(name: string, args: unknown, signal?: AbortSignal) {
			const key = String(++count);
			const result = await tools.get(name)!.execute(key, args, signal, undefined, {
				...ctx,
				executeTool(...args) {
					origins.push(key);
					return ctx.executeTool(...args);
				},
			});
			return result.details;
		},
	};
}

const read = () => answer(fauxToolCall("read", {}), { stopReason: "toolUse" });
function interrupted() {
	const started = Promise.withResolvers<void>();
	return {
		started: started.promise,
		respond: async (_: unknown, options?: { signal?: AbortSignal }) => {
			started.resolve();
			await new Promise<void>((resolve) =>
				options!.signal!.addEventListener("abort", () => resolve(), { once: true }),
			);
			return answer("", { stopReason: "aborted" });
		},
	};
}

test("CLI limits are user-controlled, replaceable and scoped to an in-memory session", async (t) => {
	const pi = fakePi();
	t.after(pi.close);
	await pi.open();
	await pi.command("compare approaches");
	assert.match(pi.messages.pop()!, /swarm_start.*\n\ncompare approaches/);
	await pi.command("limits workers=1");
	await assert.rejects(
		pi.call("swarm_start", {
			goal: "compare",
			workers: [
				{ name: "a", task: "a" },
				{ name: "b", task: "b" },
			],
		}),
		/worker limit/,
	);
	await pi.command("limits turns=4");
	assert.equal(pi.messages.pop(), 'Swarm limits {"turns":4}');
	await pi.command("limits reset");
	assert.equal(pi.messages.pop(), "Swarm limits unset");
	pi.faux.setResponses([read(), answer("checked")]);
	const report = await pi.call("subagent", { task: "inspect" });
	assert.equal(report.status, "succeeded");
	assert.equal(report.workers[0]?.name, "agent");
	assert.equal(report.workers[0]?.answer, "checked");
	assert.deepEqual(pi.calls, ["read"]);
	await pi.close();
	assert.deepEqual(await pi.call("swarm_status", {}), []);
});

test("an interrupted wait detaches, explicit cancellation stops the worker", async (t) => {
	const pi = fakePi();
	t.after(pi.close);
	const suspended = interrupted();
	pi.faux.setResponses([suspended.respond]);
	const { id } = await pi.call("subagent", { task: "hold", wait: false });
	await suspended.started;
	const abort = new AbortController();
	const waiting = pi.call("swarm_wait", { id }, abort.signal);
	abort.abort();
	await assert.rejects(waiting);
	const [run] = (await pi.call("swarm_status", { id })) as unknown as Report[];
	assert.equal(run?.status, "running");
	const stopped = await pi.call("swarm_cancel", { id });
	assert.equal(stopped.status, "cancelled");
	assert.equal(stopped.workers[0]?.status, "cancelled");
});

test("nested calls belong to the original launch despite other swarm calls and detached waits", async (t) => {
	const pi = fakePi();
	t.after(pi.close);
	const release = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	pi.faux.setResponses([
		async () => {
			started.resolve();
			await release.promise;
			return read();
		},
		read(),
		answer("second"),
		answer("first"),
	]);
	await pi.call("swarm_status", {});
	const { id } = await pi.call("subagent", { task: "one", wait: false });
	await started.promise;
	await pi.call("subagent", { task: "two" });
	release.resolve();
	await pi.call("swarm_wait", { id });
	assert.deepEqual(pi.origins, ["3", "2"]);
});

test("SQLite has a single owner, resumes unfinished work, and rechecks grants", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "swarm-recover-"));
	const file = join(dir, "session.jsonl");
	writeFileSync(file, "original");
	const first = fakePi(file);
	const next = fakePi(file);
	t.after(async () => {
		await first.close();
		await next.close();
		rmSync(dir, { recursive: true, force: true });
	});
	const suspended = interrupted();
	first.faux.setResponses([suspended.respond]);
	const { id } = await first.call("subagent", { task: "inspect", wait: false });
	await suspended.started;
	await assert.rejects(next.open(), /Cannot lock swarm state/);
	await first.close();
	next.active.length = 0;
	next.faux.setResponses([read(), answer("permission unavailable")]);
	await next.open();
	const result = await next.call("swarm_wait", { id });
	assert.equal(result.workers[0]?.answer, "permission unavailable");
	assert.deepEqual(next.calls, []);
});

test("limits precede the first turn and never carry over to a reused session path", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "swarm-fresh-"));
	const file = join(dir, "session.jsonl");
	const first = fakePi(file);
	const next = fakePi(file, "replacement");
	t.after(async () => {
		await first.close();
		await next.close();
		rmSync(dir, { recursive: true, force: true });
	});
	await first.open();
	await first.command("limits workers=3");
	assert.deepEqual(readdirSync(dir), []);
	await first.message();
	writeFileSync(file, "original");
	await first.close();
	await first.open();
	await first.command("limits");
	assert.equal(first.messages.pop(), 'Swarm limits {"workers":3}');
	await first.close();
	writeFileSync(file, "replacement");
	await next.open();
	await next.command("limits");
	assert.equal(next.messages.pop(), "Swarm limits unset");
});
