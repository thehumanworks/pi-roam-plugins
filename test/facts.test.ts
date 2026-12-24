import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	PI_WORKSPACE,
	SelectionList,
	type Static,
	until,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, Place, TEST_PLACES, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { EveryWorkflow, WorkflowKind, type WorkflowSummary } from "../contract.ts";
import { chain, example } from "../examples.ts";
import { Runner } from "../runner.ts";
import { migrateApproval, WorkflowStore } from "../store.ts";

const plugins = [fileURLToPath(new URL("../", import.meta.url)), TEST_PLACES];
const graph = chain([
	{ kind: "trigger", mode: "webhook", label: "Webhook", id: "start" },
	{ kind: "output", format: "text", label: "Output", id: "out" },
]);

async function setup() {
	const server = await testServer({ plugins }, context);
	const admin = await owner(server, context);
	const by = { kind: "person", person: admin.person } as const;
	const { parent, workspace, thing } = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const parent = await things.pi({}, ctx);
		const { workspace } = await makeWorkspace(
			things,
			Place,
			{ workspace: parent, name: "Container", input: {}, by },
			ctx,
		);
		const { thing } = await makeThing(
			things,
			WorkflowKind,
			{ workspace, name: "Workflow", input: { graph }, by },
			ctx,
		);
		return { parent, workspace, thing };
	}, context);
	const client = await server.client(admin, context);
	const token = await client.root(async (ctx) => {
		const manage = withTicks(await ctx.get(WorkflowKind.contract, { workspace, thing }), "manage");
		assert.ok(manage);
		return (await manage.automate({ enabled: true, revision: 1 }, ctx)).token;
	}, context);
	assert.ok(token);
	return { server, client, parent, workspace, thing, token };
}

test("a suspended webhook is inactive in the list on restore, without a page open or a restart", async (t) => {
	const { server, client, parent, workspace, thing, token } = await setup();
	t.after(async () => {
		await server.close(context);
		assert.deepEqual(server.errors, []);
	});
	const archive = (archived: boolean) =>
		client.root(async (ctx) => {
			const move = withTicks(await ctx.get(Workspace, { workspace: parent }), "move");
			assert.ok(move);
			await move.archiveWorkspace({ workspace, archived }, ctx);
		}, context);
	const facts = () =>
		server.host.root(async (ctx) => {
			const [row] = await (await ctx.get(Things, {})).factsOf({ rows: [thing] }, ctx);
			return row?.summary as Static<typeof WorkflowSummary.schema> | undefined;
		}, context);
	assert.equal((await facts())?.enabled, true);
	await archive(true);
	assert.equal(await facts(), undefined);
	await server.host.root(async (ctx) => {
		const runner = await ctx.get(Runner, {});
		const digest = createHash("sha256").update(token).digest("hex");
		assert.equal(
			await runner.hook({ workflow: thing, request: { kind: "webhook", digest, delivery: "1" }, text: "" }, ctx),
			"missing",
		);
		const store = await ctx.get(WorkflowStore, {});
		const [row] = (await store.definitions.one.page({ workflow: thing }, 1, ctx)).items;
		assert.equal(row?.saved.enabled, false);
	}, context);
	await archive(false);
	assert.equal((await facts())?.enabled, false);
});

test("startup repairs a committed definition whose publication was lost", async (t) => {
	const fixture = await setup();
	let { server } = fixture;
	const { thing } = fixture;
	t.after(async () => {
		await server.close(context);
		assert.deepEqual(server.errors, []);
	});
	const updatedAt = await server.host.root(async (ctx) => {
		// Simulate an interruption between store.save and runner.publish.
		const store = await ctx.get(WorkflowStore, {});
		await store.save({ workflow: thing, version: { revision: 1, graph: example("basic") } }, ctx);
		const [row] = (await store.definitions.one.page({ workflow: thing }, 1, ctx)).items;
		assert.ok(row);
		const [world] = await (await ctx.get(Things, {})).factsOf({ rows: [thing] }, ctx);
		assert.equal((world?.summary as Static<typeof WorkflowSummary.schema>).enabled, true);
		return row.saved.updatedAt;
	}, context);
	server = await server.restart(context);
	await server.host.root(async (ctx) => {
		const selection = await ctx.get(SelectionList, {
			screen: "workflow-facts",
			workspace: PI_WORKSPACE,
			selection: EveryWorkflow.name,
		});
		const { rows } = await until(
			selection.list,
			(list) =>
				list.rows.some(
					(row) =>
						row.row === thing && (row.summary as Static<typeof WorkflowSummary.schema> | null)?.enabled === false,
				),
			within("summary repaired", ctx),
		);
		const row = rows.find((row) => row.row === thing);
		assert.deepEqual(row?.summary, { mode: "manual", steps: 3, ready: true, enabled: false, updatedAt });
		assert.equal(row?.touchedAt, updatedAt);
	}, context);
});

test("tool-free automation approvals do not authorize agent tools on upgrade", () => {
	for (const digest of ["", "webhook"]) {
		const approval = { by: { kind: "person", person: "owner" }, workspace: "project", digest };
		assert.equal(migrateApproval({ ...approval, session: "execution" }), null);
		assert.deepEqual(migrateApproval(approval), approval);
	}
	assert.equal(migrateApproval(null), null);
});
