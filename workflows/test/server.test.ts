import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	epochNow,
	type PiRoamPrincipal,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	owner,
	type PagePerson,
	person,
	type TestServer,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { type Graph, type WorkflowId, WorkflowKind } from "../contract.ts";
import { chain, example } from "../examples.ts";
import { WorkflowStore } from "../store.ts";

let server: TestServer;
let workspace: WorkspaceId;
let author: PagePerson;
let thing: WorkflowId;
const base = example("basic");
const location = () => ({ workspace, thing });
const op = async <T>(by: PagePerson, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
	(await server.client(by, context)).root(fn, context);
beforeEach(async () => {
	server = await testServer({ plugins: [fileURLToPath(new URL("../", import.meta.url))] }, context);
	author = await owner(server, context);
	workspace = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	thing = await server.host.root(
		async (ctx) =>
			(
				await makeThing(
					await ctx.get(Things, {}),
					WorkflowKind,
					{
						workspace,
						name: "Example",
						input: { graph: base },
						by: { kind: "person", person: author.person },
					},
					ctx,
				)
			).thing,
		context,
	);
});
afterEach(async () => {
	await server?.close(context);
	assert.deepEqual(server?.errors, []);
});

it("keeps definitions and per-run results over restart; two writers cannot clobber one revision", async () => {
	const candidate = chain([
		{ id: "start", kind: "trigger", label: "Manual", mode: "manual" },
		{ id: "data", kind: "input", type: "file", label: "File" },
		{ id: "out", kind: "output", format: "json", pointer: "/items/0", label: "Result" },
	]);
	await op(author, async (ctx) => {
		const edit = withTicks(await ctx.get(WorkflowKind.contract, location()), "edit");
		assert.ok(edit);
		const write = () => edit.save({ revision: 1, graph: candidate }, ctx);
		const results = await Promise.allSettled([write(), write()]);
		assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
		assert.equal(edit.saved.value.revision, 2);
		await assert.rejects(edit.runNow({ revision: 1 }, ctx), /revision conflict/);
		await assert.rejects(edit.runNow({ revision: 2 }, ctx), /Supply an input/);
		const { run } = await edit.runNow(
			{
				revision: 2,
				inputs: [
					{ type: "file", id: "data", name: "tasks.json", text: '{"items":[false,"PRIVATE_OTHER_FIELDS"]}' },
				],
			},
			ctx,
		);
		await edit.save({ revision: 2, graph: base }, ctx);
		const runs = await until(
			edit.history,
			(records) => records.some((r) => r.run === run && r.state !== "running"),
			within("result", ctx),
		);
		assert.equal(runs[0]?.state, "succeeded", JSON.stringify(runs));
		assert.equal(runs[0]?.steps.at(-1)?.result, "false");
		assert.equal(runs[0]?.revision, 2);
		assert.ok(!JSON.stringify(runs).includes("PRIVATE_OTHER_FIELDS"));
	});
	server = await server.restart(context);
	await op(author, async (ctx) => {
		const read = withTicks(await ctx.get(WorkflowKind.contract, location()), "read");
		assert.ok(read);
		assert.deepEqual(read.saved.value.graph, base);
		assert.equal(read.saved.value.revision, 3);
		assert.equal(read.history.value[0]?.steps.at(-1)?.result, "false");
	});
});

it("allows sharing a definition without giving others previous inputs, outputs, edit or activation rights", async () => {
	const guest = await person(server, { name: "Guest", in: [] }, context);
	const grant = async (role: "viewer" | "participant" | "editor") =>
		op(author, async (ctx) => {
			const scope = withTicks(await ctx.get(Workspace, { workspace }), "share");
			assert.ok(scope);
			await scope.setRole({ thing, party: { kind: "person", person: guest.person }, role }, ctx);
		});
	await op(author, async (ctx) => {
		const run = withTicks(await ctx.get(WorkflowKind.contract, location()), "run");
		assert.ok(run);
		await run.runNow({ revision: 1, inputs: [{ id: "input", type: "text", text: "for the author" }] }, ctx);
		await until(run.history, (rows) => rows[0]?.state === "succeeded", within("run", ctx));
	});
	await grant("viewer");
	await op(guest, async (ctx) => {
		const ref = await ctx.get(WorkflowKind.contract, location());
		const visible = withTicks(ref, "read");
		assert.ok(visible);
		assert.deepEqual(visible.saved.value.graph, base);
		assert.deepEqual(visible.history.value, []);
		assert.equal(withTicks(ref, "run"), undefined);
	});
	await grant("participant");
	await op(guest, async (ctx) => {
		const ref = await ctx.get(WorkflowKind.contract, location());
		const run = withTicks(ref, "run");
		assert.ok(run);
		assert.equal(withTicks(ref, "edit"), undefined);
		await run.runNow({ revision: 1 }, ctx);
		const own = await until(run.history, (rows) => rows[0]?.state === "succeeded", within("run", ctx));
		assert.equal(own.length, 1);
		assert.equal(own[0]?.steps.at(-1)?.result, "Hello, Pi!");
	});
	await grant("editor");
	await op(guest, async (ctx) => {
		const ref = await ctx.get(WorkflowKind.contract, location());
		assert.ok(withTicks(ref, "edit"));
		assert.equal(withTicks(ref, "manage"), undefined);
	});
});
it("keeps drafts, rejects cycles and duplicate wires, and fails invalid JSON at its output", async () => {
	await op(author, async (ctx) => {
		const edit = withTicks(await ctx.get(WorkflowKind.contract, location()), "edit");
		assert.ok(edit);
		const graph: Graph = { ...base, edges: [...base.edges, { from: "input", to: "result" }] };
		await assert.rejects(edit.save({ revision: 1, graph }, ctx), /already connected/);
		const loop = chain([
			{ kind: "trigger", label: "Start", mode: "manual", id: "start" },
			{ kind: "agent", label: "A", id: "a", prompt: "a" },
			{ kind: "agent", label: "B", id: "b", prompt: "b" },
		]);
		loop.edges.push({ from: "b", to: "a" });
		await assert.rejects(edit.save({ revision: 1, graph: loop }, ctx), /loop/);
		await edit.save({ revision: 1, graph: { ...base, edges: [] } }, ctx);
		await assert.rejects(edit.runNow({ revision: 2 }, ctx), /Connect/);
		await edit.save(
			{
				revision: 2,
				graph: { ...base, nodes: base.nodes.map((n) => (n.kind === "output" ? { ...n, format: "json" } : n)) },
			},
			ctx,
		);
		await edit.runNow({ revision: 3 }, ctx);
		const runs = await until(edit.history, (rows) => rows[0]?.state === "failed", within("failed parse", ctx));
		assert.equal(runs[0]?.steps.at(-1)?.state, "failed");
		assert.match(runs[0]?.error ?? "", /Invalid JSON/);
	});
});

it("commits Stop before accepting a late result and marks abandoned claims interrupted on restart", async () => {
	const begin = () =>
		server.host.root(async (ctx) => {
			const store = await ctx.get(WorkflowStore, {});
			const ask = () =>
				store.begin(
					{
						workflow: thing,
						request: {
							kind: "manual",
							by: { kind: "person", person: author.person },
							workspace,
							launch: { revision: 1 },
						},
						now: epochNow(),
					},
					ctx,
				);
			const answer = await ask();
			assert.equal(answer.kind, "accepted");
			assert.equal((await ask()).kind, "busy");
			const run = answer.claim.report.run;
			assert.equal(await store.update({ workflow: thing, run, change: { kind: "start", id: "start" } }, ctx), true);
			return run;
		}, context);
	const first = await begin();
	await op(author, async (ctx) => {
		const run = withTicks(await ctx.get(WorkflowKind.contract, location()), "run");
		assert.ok(run);
		await run.cancel({ run: first }, ctx);
	});
	await server.host.root(async (ctx) => {
		const store = await ctx.get(WorkflowStore, {});
		assert.equal(
			await store.update({ workflow: thing, run: first, change: { kind: "finish", id: "start" } }, ctx),
			false,
		);
	}, context);
	await begin();
	server = await server.restart(context);
	await op(author, async (ctx) => {
		const run = withTicks(await ctx.get(WorkflowKind.contract, location()), "read");
		assert.ok(run);
		const history = await until(run.history, (rows) => rows[0]?.state === "interrupted", within("interrupted", ctx));
		assert.deepEqual(
			history.map((row) => row.state),
			["interrupted", "cancelled"],
		);
	});
});
