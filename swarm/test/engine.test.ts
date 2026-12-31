// Real task scheduling, cancellation and storage, with scripted local model turns.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { awaitWithContext, BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
	fauxAssistantMessage as answer,
	type FauxResponseFactory,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import * as durable from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createEngine } from "../core/engine.ts";
import type { Assignment, Host, Report, Start } from "../core/types.ts";

async function open(t: TestContext, { filename = ":memory:", host }: { filename?: string; host?: Host } = {}) {
	const engine = createEngine(durable, host);
	const registry = durable.createRegistry();
	registry.install(engine.extension);
	const fake = fauxProvider();
	const models = createModels();
	models.setProvider(fake.provider);
	const { provider, id: modelId } = fake.getModel();
	const h = await durable.Harness.open(
		await openNodeSqliteStorage(filename),
		{
			models,
			registry,
			settings: { retry: { maxRetries: 0 } },
		},
		ctx,
	);
	if (filename === ":memory:") t.after(() => h.close(ctx));
	const root = await h.root(ctx, { agent: { model: { provider, modelId } } });
	// The caller supplies responses before resuming unfinished work on reopen.
	const start = (key: string, plan: Start) => engine.start(h, root.id, key, plan, ctx);
	return { engine, h, fake, root, start };
}

function worker(name: string, ...after: string[]): Assignment {
	return { name, task: `Research ${name}`, after };
}

function receipt(report: Report, name: string) {
	const entry = report.workers.find((w) => w.name === name);
	assert.ok(entry, `Missing receipt for ${name}`);
	return entry;
}

// A request stays in flight until released by the test, cancelled, or closed.
function gate(releaseOn?: AbortSignal) {
	const started = Promise.withResolvers<AbortSignal>();
	const released = Promise.withResolvers<void>();
	const respond: FauxResponseFactory = async (_, options) => {
		const signal = options!.signal!;
		(releaseOn ?? signal).addEventListener("abort", () => released.resolve(), { once: true });
		started.resolve(signal);
		await released.promise;
		return answer("finished");
	};
	return { respond, started: started.promise, release: released.resolve };
}

async function onDisk(t: TestContext, host?: Host) {
	const directory = await mkdtemp(join(tmpdir(), "swarm-"));
	const filename = join(directory, "session.sqlite");
	let active = await open(t, { filename, host });
	t.after(async () => {
		await active.h.close(ctx);
		await rm(directory, { recursive: true, force: true });
	});
	return {
		...active,
		async reopen() {
			await active.h.close(ctx);
			active = await open(t, { filename, host });
			return active;
		},
	};
}

test("failed host registration prevents model submission", async (t) => {
	const { h, fake, start } = await open(t, {
		host: {
			async prepare() {
				throw new Error("Host denied conversation");
			},
		},
	});
	h.resume();
	const result = await start("denied", { goal: "Inspect", workers: [worker("a")] });
	assert.equal(result.status, "failed");
	assert.match(receipt(result, "a").error!, /Host denied conversation/);
	assert.equal(fake.state.callCount, 0);
});

test("a join gets the common brief and both direct answers in a fresh conversation", async (t) => {
	const { h, fake, start } = await open(t);
	h.resume();
	const prompts: string[] = [];
	const respond: FauxResponseFactory = ({ messages }) => {
		const prompt = JSON.stringify(messages);
		prompts.push(prompt);
		if (prompt.includes("Research alpha")) return answer("alpha-finding");
		if (prompt.includes("Research beta")) return answer("beta-finding");
		if (prompt.includes("Research review")) return answer("joint-finding");
		return answer("final-finding");
	};
	fake.setResponses([respond, respond, respond, respond]);
	const result = await start("join", {
		goal: "Check the release",
		context: "Use the changelog",
		workers: [worker("alpha"), worker("beta"), worker("review", "alpha", "beta"), worker("publish", "review")],
	});
	assert.equal(result.status, "succeeded");
	assert.equal(receipt(result, "publish").answer, "final-finding");
	assert.equal(new Set(result.workers.map((w) => w.conversation)).size, 4);
	assert.equal(prompts.length, 4);
	for (const prompt of prompts) {
		assert.match(prompt, /Check the release/);
		assert.match(prompt, /Use the changelog/);
	}
	assert.match(prompts[2]!, /alpha-finding/);
	assert.match(prompts[2]!, /beta-finding/);
	assert.match(prompts[3]!, /joint-finding/);
	assert.doesNotMatch(prompts[3]!, /alpha-finding|beta-finding/);
});

test("a model failure blocks descendants without dropping independent results", async (t) => {
	const { h, fake, start } = await open(t);
	h.resume();
	const respond: FauxResponseFactory = ({ messages }) =>
		JSON.stringify(messages).includes("Research broken")
			? answer("", { stopReason: "error", errorMessage: "source unavailable" })
			: answer("independent result");
	fake.setResponses([respond, respond]);
	const result = await start("failure", {
		goal: "Investigate",
		workers: [worker("broken"), worker("ok"), worker("merge", "broken", "ok"), worker("finish", "merge")],
	});
	assert.equal(result.status, "failed");
	assert.equal(receipt(result, "broken").status, "failed");
	assert.ok(receipt(result, "broken").error);
	assert.equal(receipt(result, "ok").answer, "independent result");
	for (const name of ["merge", "finish"]) {
		assert.equal(receipt(result, name).status, "blocked");
		assert.equal(receipt(result, name).conversation, undefined);
	}
	assert.equal(fake.state.callCount, 2);
});

test("worker admission and turn limits can be replaced and reset", async (t) => {
	const { engine, h, fake, start } = await open(t);
	h.resume();
	assert.deepEqual(await engine.limits(h, ctx), {});
	await engine.limits(h, ctx, { workers: 1 });
	await assert.rejects(start("big", { goal: "Compare", workers: [worker("a"), worker("b")] }), /worker/i);
	assert.deepEqual(await engine.status(h, undefined, ctx), []);
	assert.equal(fake.state.callCount, 0);
	await engine.limits(h, ctx, { turns: 1 });
	assert.deepEqual(await engine.limits(h, ctx), { turns: 1 });
	const toolRound = answer([fauxToolCall("ping", {})], { stopReason: "toolUse" });
	fake.setResponses([toolRound]);
	const plan = { goal: "Try a tool", workers: [worker("a")] };
	const limited = await start("limited", plan);
	assert.equal(limited.status, "failed");
	assert.match(receipt(limited, "a").error!, /turn_limit/);
	assert.equal(fake.state.callCount, 1);
	await engine.limits(h, ctx, {});
	assert.deepEqual(await engine.limits(h, ctx), {});
	fake.setResponses([toolRound, answer("recovered")]);
	assert.equal(receipt(await start("reset", plan), "a").answer, "recovered");
	assert.equal(fake.state.callCount, 3);
});

test("concurrent runs share parallel slots and refill them without a global barrier", { timeout: 10000 }, async (t) => {
	const { engine, h, fake, start } = await open(t);
	h.resume();
	await engine.limits(h, ctx, { parallel: 2 });
	const slow = gate();
	const counts: number[] = [];
	const countRunning: FauxResponseFactory = async () => {
		const runs = await engine.status(h, undefined, ctx);
		counts.push(runs.flatMap((r) => r.workers).filter((w) => w.status === "running").length);
		return answer("quick");
	};
	fake.setResponses([slow.respond, countRunning, countRunning]);
	const plan = { goal: "Long request", wait: false, workers: [worker("slow")] };
	const handle = await start("slow", plan);
	assert.equal(handle.status, "running");
	await slow.started;
	assert.equal((await start("slow", plan)).id, handle.id);
	await assert.rejects(start("slow", { ...plan, goal: "Another request" }), /different plan/);
	const quick = await start("quick", { goal: "Short requests", workers: [worker("a"), worker("b")] });
	assert.equal(quick.status, "succeeded");
	assert.deepEqual(counts, [2, 2]);
	slow.release();
	assert.equal((await engine.wait(h, handle.id, ctx)).status, "succeeded");
	assert.equal(fake.state.callCount, 3);
});

test(
	"board snapshots are attributed, replay-safe and scoped to shared workers of one run",
	{ timeout: 10000 },
	async (t) => {
		const { engine, h, fake, root, start } = await open(t);
		h.resume();
		const gates = [gate(), gate(), gate(), gate()];
		fake.setResponses(gates.map((g) => g.respond));
		const plan = { goal: "Share", shared: true, wait: false, workers: [worker("writer"), worker("reader")] };
		const shared = await start("shared", plan);
		const other = await start("other", { ...plan, workers: [worker("writer")] });
		const privateRun = await start("private", { ...plan, shared: false, workers: [worker("writer")] });
		await Promise.all(gates.map((g) => g.started));
		const conversation = async (id: string, name: string) => {
			const [run] = await engine.status(h, id, ctx);
			return receipt(run!, name).conversation!;
		};
		const writer = await conversation(shared.id, "writer");
		const reader = await conversation(shared.id, "reader");
		const post = { key: "post", text: "Check appendix C" };
		const notes = [{ author: "writer", text: post.text }];
		assert.deepEqual(await engine.board(h, reader, ctx), []);
		await engine.board(h, writer, ctx, post);
		await engine.board(h, writer, ctx, post);
		await assert.rejects(engine.board(h, writer, ctx, { ...post, text: "Changed" }), /key/i);
		assert.deepEqual(await engine.board(h, reader, ctx), notes);
		assert.deepEqual(await engine.board(h, await conversation(other.id, "writer"), ctx), []);
		await assert.rejects(engine.board(h, await conversation(privateRun.id, "writer"), ctx, post));
		await assert.rejects(engine.board(h, root.id, ctx, post));
		for (const g of gates) g.release();
		assert.deepEqual((await engine.wait(h, shared.id, ctx)).notes, notes);
		await assert.rejects(engine.board(h, writer, ctx));
		for (const run of [other, privateRun]) assert.deepEqual((await engine.wait(h, run.id, ctx)).notes, []);
	},
);

test(
	"another run can reuse a slot during cancellation without reporting the aborted worker as failed",
	{ timeout: 10000 },
	async (t) => {
		const { engine, h, fake, start } = await open(t);
		h.resume();
		await engine.limits(h, ctx, { parallel: 2 });
		const slow = gate();
		// Keep one provider draining after abort so the other coordinator reaps
		// the first aborted worker before cancellation of its run finishes.
		const draining = gate(t.signal);
		const next = gate();
		fake.setResponses([slow.respond, draining.respond, next.respond]);
		const run = await start("cancel", {
			goal: "Stop",
			wait: false,
			workers: [worker("a"), worker("b"), worker("later", "a", "b")],
		});
		const signals = await Promise.all([slow.started, draining.started]);
		const other = await start("keep", { goal: "Continue", wait: false, workers: [worker("other")] });
		const stopping = engine.cancel(h, run.id, ctx);
		await next.started;
		draining.release();
		next.release();
		const cancelled = await stopping;
		for (const signal of signals) assert.equal(signal.aborted, true);
		assert.equal(cancelled.status, "cancelled");
		assert.deepEqual(
			cancelled.workers.map((w) => w.status),
			["cancelled", "cancelled", "cancelled"],
		);
		assert.deepEqual(await engine.wait(h, run.id, ctx), cancelled);
		assert.equal(receipt(await engine.wait(h, other.id, ctx), "other").answer, "finished");
		assert.equal(fake.state.callCount, 3);
	},
);

test(
	"closing during registration retries the same conversation before its first input",
	{ timeout: 10000 },
	async (t) => {
		const registered: durable.ConversationId[] = [];
		const preparing = Promise.withResolvers<void>();
		const first = await onDisk(t, {
			async prepare({ conversation }, context) {
				registered.push(conversation);
				if (registered.length === 1) {
					preparing.resolve();
					await awaitWithContext(new Promise<void>(() => {}), context);
				}
			},
		});
		first.h.resume();
		const run = await first.start("register", { goal: "Register", wait: false, workers: [worker("a")] });
		await preparing.promise;
		const { engine, h, fake } = await first.reopen();
		assert.equal(first.fake.state.callCount, 0);
		fake.setResponses([answer("registered")]);
		h.resume();
		const result = await engine.wait(h, run.id, ctx);
		const { conversation, answer: output } = receipt(result, "a");
		assert.equal(output, "registered");
		assert.deepEqual(registered, [conversation, conversation]);
		assert.equal(fake.state.callCount, 1);
	},
);

test(
	"SQLite reopen resumes one interrupted input and preserves completed work and request keys",
	{ timeout: 10000 },
	async (t) => {
		const first = await onDisk(t);
		first.h.resume();
		await first.engine.limits(first.h, ctx, { parallel: 1 });
		const slow = gate();
		first.fake.setResponses([answer("saved evidence"), slow.respond]);
		const plan = { goal: "Recover", workers: [worker("source"), worker("review", "source")] };
		const run = await first.start("same", { ...plan, wait: false });
		const signal = await slow.started;
		const [before] = await first.engine.status(first.h, run.id, ctx);
		const { h, start, fake, engine } = await first.reopen();
		assert.equal(signal.aborted, true);

		const inputs: string[] = [];
		fake.setResponses([
			({ messages }) => {
				for (const m of messages) if (m.role === "user") inputs.push(JSON.stringify(m.content));
				return answer("reviewed");
			},
		]);
		h.resume();
		assert.deepEqual(await engine.limits(h, ctx), { parallel: 1 });
		const result = await start("same", plan);
		assert.equal(result.id, run.id);
		assert.equal(result.status, "succeeded");
		assert.deepEqual(receipt(result, "source"), receipt(before!, "source"));
		assert.equal(receipt(result, "review").conversation, receipt(before!, "review").conversation);
		assert.equal(receipt(result, "review").answer, "reviewed");
		assert.equal(inputs.length, 1);
		assert.match(inputs[0]!, /saved evidence/);
		assert.deepEqual(await start("same", plan), result);
		assert.deepEqual(await engine.status(h, undefined, ctx), [result]);
		assert.equal(fake.state.callCount, 1);
	},
);

test("a truncated answer cannot satisfy a handoff", async (t) => {
	const { fake, start } = await open(t);
	fake.setResponses([answer("partial output", { stopReason: "length" })]);
	const report = await start("truncated", { goal: "Check", workers: [worker("review", "source"), worker("source")] });
	assert.equal(report.status, "failed");
	assert.match(receipt(report, "source").error!, /truncated/);
	assert.equal(receipt(report, "review").status, "blocked");
	assert.equal(fake.state.callCount, 1);
});

test("clearing a cap wakes blocked runs without waiting on a stalled worker", { timeout: 10000 }, async (t) => {
	const { engine, h, fake, start } = await open(t);
	await engine.limits(h, ctx, { parallel: 1 });
	const stalled = gate();
	fake.setResponses([stalled.respond, answer("second")]);
	const run = await start("slow", { goal: "Stalled", workers: [worker("slow")], wait: false });
	await stalled.started;
	const blocked = await start("fast", { goal: "Other", workers: [worker("fast")], wait: false });
	// Wait for a real join on capacity before changing the cap.
	while ((await h.getTask(Number(blocked.id) as durable.TaskId, ctx))?.state.status !== "waiting")
		await new Promise((resolve) => setImmediate(resolve));
	await engine.limits(h, ctx, {});
	assert.equal(receipt(await engine.wait(h, blocked.id, ctx), "fast").answer, "second");
	stalled.release();
	await engine.wait(h, run.id, ctx);
	assert.deepEqual((await h.inspect(ctx)).tasks, []);
});
