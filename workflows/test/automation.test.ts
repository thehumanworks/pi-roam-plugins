import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	epochNow,
	epochPlus,
	NO_TIME,
	type PiRoamPrincipal,
	type Rung,
	sleep,
	until,
	uuidv7,
	Workspace,
	type WorkspaceId,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner,
	type PagePerson,
	person,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { type Graph, type Run, type WorkflowId, WorkflowKind } from "../contract.ts";
import { chain } from "../examples.ts";
import { WorkflowStore } from "../store.ts";
import { newToken } from "../webhook.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const RESULT = { kind: "output", format: "text", id: "result", label: "Result" } as const;
const HOOK_GRAPH = chain([
	{ kind: "trigger", mode: "webhook", id: "start", label: "Webhook" },
	{ ...RESULT, format: "json", pointer: "/status" },
]);
const scheduleGraph = (minutes: number) =>
	chain([{ kind: "trigger", mode: "schedule", everyMinutes: minutes, id: "start", label: "Schedule" }, RESULT]);
const result = (run: Run) => run.steps.find((step) => step.id === RESULT.id)?.result;

async function signedIn(server: TestServer, workspace: WorkspaceId, who: PagePerson) {
	const client = await server.client(who, context);
	const as = <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) => client.root(fn, context);
	const hold = (workflow: WorkflowId, ctx: Ctx<PiRoamPrincipal>) =>
		ctx.get(WorkflowKind.contract, { workspace, thing: workflow });
	return {
		make: (name: string, graph: Graph) =>
			as(async (ctx) => {
				const place = await ctx.get(Workspace, { workspace });
				assert.ok(place.makeThing, "the owner can create workflows here");
				const { thing } = await place.makeThing({ kind: WorkflowKind.name, name, input: { graph } }, ctx);
				return thing as WorkflowId;
			}),
		grant: (workflow: WorkflowId, to: PagePerson, role: Rung) =>
			as(async (ctx) => {
				const share = withTicks(await ctx.get(Workspace, { workspace }), "share");
				assert.ok(share);
				await share.setRole({ thing: workflow, party: { kind: "person", person: to.person }, role }, ctx);
			}),
		canManage: (workflow: WorkflowId) =>
			as(async (ctx) => withTicks(await hold(workflow, ctx), "manage") !== undefined),
		activate: (workflow: WorkflowId, revision: number, enabled = true) =>
			as(async (ctx) => {
				const manage = withTicks(await hold(workflow, ctx), "manage");
				assert.ok(manage, "automation requires the person's Manage tick");
				return manage.automate({ revision, enabled }, ctx);
			}),
		save: (workflow: WorkflowId, revision: number, graph: Graph) =>
			as(async (ctx) => {
				const edit = withTicks(await hold(workflow, ctx), "edit");
				assert.ok(edit);
				return edit.save({ revision, graph }, ctx);
			}),
		saved: (workflow: WorkflowId) =>
			as(async (ctx) => {
				const read = withTicks(await hold(workflow, ctx), "read");
				assert.ok(read);
				return read.saved.value;
			}),
		history: (workflow: WorkflowId) =>
			as(async (ctx) => {
				const read = withTicks(await hold(workflow, ctx), "read");
				assert.ok(read);
				return read.history.value;
			}),
		runNow: (workflow: WorkflowId, revision: number) =>
			as(async (ctx) => {
				const run = withTicks(await hold(workflow, ctx), "run");
				assert.ok(run);
				return run.runNow({ revision }, ctx);
			}),
		childSessions: () =>
			as(async (ctx) => {
				const { children } = await ctx.get(Workspace, { workspace });
				assert.ok(children);
				const { rows } = await until(children, () => true, ctx);
				return rows.filter((row) => row.kind === SessionWorkspace.name).map((row) => row.workspace);
			}),
		settled: (workflow: WorkflowId, count: number) =>
			as(async (ctx) => {
				const read = withTicks(await hold(workflow, ctx), "read");
				assert.ok(read);
				const rows = await until(
					read.history,
					(rows) => rows.length >= count && rows[0]?.state !== "running",
					withAbortSignal(AbortSignal.timeout(9_000), ctx),
				);
				const run = rows[0];
				assert.equal(rows.length, count);
				assert.ok(run);
				return run;
			}),
	};
}

async function fixture(t: TestContext, withModel = false) {
	const server = await testServer(
		{ plugins: withModel ? [ROOT, TEST_MODEL_PROVIDER] : [ROOT], bases: "installed" },
		context,
	);
	t.after(async () => {
		await server.close(context);
		assert.deepEqual(server.errors, []);
	});
	const admin = await owner(server, context);
	const workspace = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const asAdmin = await signedIn(server, workspace, admin);
	return {
		server,
		admin,
		workspace,
		asAdmin,
		withStore: <T>(fn: (store: Awaited<ReturnType<typeof storeIn>>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
			server.host.root(async (ctx) => fn(await storeIn(ctx), ctx), context),
		post: async (
			workflow: WorkflowId,
			token: string | null,
			delivery: string | null,
			body = '{ "status": "deployed" }',
			contentType = "application/json",
		) => {
			const headers = new Headers({ "Content-Type": contentType });
			if (token !== null) headers.set("Authorization", `Bearer ${token}`);
			if (delivery !== null) headers.set("Idempotency-Key", delivery);
			const response = await fetch(`http://127.0.0.1:${server.port}/nothumanwork.workflows/hooks/${workflow}`, {
				method: "POST",
				body,
				headers,
				signal: AbortSignal.timeout(5_000),
			});
			return { status: response.status, text: await response.text() };
		},
	};
}

const storeIn = (ctx: Ctx<PiRoamPrincipal>) => ctx.get(WorkflowStore, {});

test(
	"real webhooks run the approved revision once, rotate bearers and stop after any save",
	{ timeout: 15_000 },
	async (t) => {
		const { server, admin, asAdmin, post, withStore } = await fixture(t);
		const workflow = await asAdmin.make("Deploy notices", HOOK_GRAPH);
		assert.equal((await asAdmin.saved(workflow)).enabled, false);
		const unknown = await post(uuidv7() as WorkflowId, newToken().token, "unknown");
		assert.equal(unknown.status, 401);
		const { token, generation } = await asAdmin.activate(workflow, 1);
		assert.ok(token && generation);
		const digest = createHash("sha256").update(token).digest("hex");
		const active = await asAdmin.saved(workflow);
		assert.equal(active.enabled, true);
		assert.equal(active.generation, generation);
		assert.ok(!JSON.stringify(active).includes(token) && !JSON.stringify(active).includes(digest));
		for (const invalid of [null, newToken().token, server.token(admin)]) {
			assert.deepEqual(
				await post(workflow, invalid, "invalid"),
				unknown,
				"a Pi sign-in is not an ingress credential",
			);
		}
		assert.equal((await post(workflow, token, null)).status, 400);
		assert.equal((await post(workflow, token, "bad-json", "{ invalid JSON")).status, 400);
		assert.equal((await post(workflow, token, "bad-type", "event", "text/html")).status, 415);
		assert.equal((await post(workflow, token, "too-big", "x".repeat(32 * 1024 + 1), "text/plain")).status, 413);
		assert.deepEqual(await asAdmin.history(workflow), []);

		const [first, repeated] = await Promise.all([
			post(workflow, token, "deploy-1"),
			post(workflow, token, "deploy-1"),
		]);
		assert.deepEqual(first, { status: 202, text: "{}" });
		assert.deepEqual(repeated, first);
		const ran = await asAdmin.settled(workflow, 1);
		assert.deepEqual([ran.source, ran.state, ran.revision, result(ran)], ["webhook", "succeeded", 1, '"deployed"']);
		assert.deepEqual(await post(workflow, token, "deploy-1", '{"status":"not the original"}'), first);
		assert.deepEqual(await asAdmin.history(workflow), [ran]);

		const { token: rotated, generation: replacement } = await asAdmin.activate(workflow, 1);
		assert.ok(rotated && replacement);
		assert.notEqual(replacement, generation);
		// Model the end of a permission check that started under the previous approval.
		assert.equal(await withStore((store, ctx) => store.suspendHook({ workflow, digest }, ctx)), false);
		assert.equal((await asAdmin.saved(workflow)).generation, replacement);
		assert.notEqual(rotated, token);
		assert.deepEqual(await post(workflow, token, "deploy-2"), unknown);
		assert.deepEqual(await post(workflow, rotated, "deploy-2", '{"status":"rotated"}'), first);
		assert.equal(result(await asAdmin.settled(workflow, 2)), '"rotated"');

		assert.equal(await asAdmin.save(workflow, 1, HOOK_GRAPH), 2, "even saving the same graph invalidates approval");
		assert.equal((await asAdmin.saved(workflow)).enabled, false);
		assert.deepEqual(await post(workflow, rotated, "deploy-3"), unknown);
		assert.equal((await asAdmin.history(workflow)).length, 2);
		await assert.rejects(asAdmin.activate(workflow, 1), /revision|changed/i);
	},
);

test("automatic runs belong to the approving person, who must retain Manage", { timeout: 15_000 }, async (t) => {
	const { server, workspace, asAdmin, post } = await fixture(t);
	const workflow = await asAdmin.make("Delegated deploy", HOOK_GRAPH);
	const delegate = await person(server, { name: "Delegate" }, context);
	await asAdmin.grant(workflow, delegate, "editor");
	const editor = await signedIn(server, workspace, delegate);
	assert.equal((await editor.saved(workflow)).revision, 1);
	assert.equal(await editor.canManage(workflow), false);
	await asAdmin.grant(workflow, delegate, "admin");
	const { token } = await editor.activate(workflow, 1);
	assert.ok(token);
	assert.equal((await post(workflow, token, "under-delegate")).status, 202);
	const ran = await editor.settled(workflow, 1);
	assert.equal(ran.state, "succeeded");
	assert.deepEqual(await asAdmin.history(workflow), [], "run contents do not transfer to another workflow admin");

	await asAdmin.grant(workflow, delegate, "editor");
	assert.equal(await editor.canManage(workflow), false);
	assert.equal((await post(workflow, newToken().token, "unrelated")).status, 401);
	assert.equal((await asAdmin.saved(workflow)).enabled, true, "an unknown token never changes the approval");
	assert.equal((await post(workflow, token, "after-revoke")).status, 401);
	const suspended = await asAdmin.saved(workflow);
	assert.equal(suspended.enabled, false);
	assert.equal(suspended.generation, undefined);
	assert.equal((await post(workflow, token, "under-delegate")).status, 401, "a replay still needs current authority");
	await asAdmin.grant(workflow, delegate, "admin");
	assert.equal((await post(workflow, token, "after-restore")).status, 401, "restoring Manage requires fresh approval");
	assert.deepEqual(await editor.history(workflow), [ran], "a refused delivery does not create a failed run row");
});

test(
	"the real store claims only due intervals, skips overlaps and advances one late claim",
	{ timeout: 15_000 },
	async (t) => {
		const { admin, workspace, asAdmin, withStore } = await fixture(t);
		const period = 120_000;
		const graph = scheduleGraph(2);
		const workflow = await asAdmin.make("Rounds", graph);
		const before = epochNow();
		assert.deepEqual(await asAdmin.activate(workflow, 1), { token: null });
		const first = (await asAdmin.saved(workflow)).nextAt;
		assert.ok(first >= epochPlus(before, period) && first <= epochPlus(epochNow(), period));

		await withStore(async (store, ctx) => {
			const read = async () => {
				const [row] = (await store.definitions.one.page({ workflow }, 1, ctx)).items;
				assert.ok(row);
				return row.saved;
			};
			const claim = (now: typeof first) => store.begin({ workflow, request: { kind: "schedule" }, now }, ctx);
			const early = epochPlus(first, -1);
			assert.deepEqual((await store.definitions.due.page({ now: early }, 10, ctx)).items, []);
			assert.deepEqual(await claim(early), { kind: "missing" });
			assert.equal((await store.definitions.due.page({ now: first }, 10, ctx)).items[0]?.workflow, workflow);

			const due = await claim(first);
			assert.equal(due.kind, "accepted");
			assert.deepEqual(due.claim.by, { kind: "person", person: admin.person });
			assert.equal(due.claim.workspace, workspace);
			assert.deepEqual(due.claim.graph, graph);
			assert.deepEqual(
				[due.claim.report.source, due.claim.report.startedAt, due.claim.report.revision],
				["schedule", first, 1],
			);
			assert.deepEqual(await claim(first), { kind: "missing" });
			const second = epochPlus(first, period);
			assert.equal((await read()).nextAt, second);
			assert.deepEqual(await claim(second), { kind: "busy" });
			assert.equal(
				(await read()).nextAt,
				epochPlus(first, 2 * period),
				"the overlapping interval is skipped, not queued",
			);
			assert.equal(
				await store.update({ workflow, run: due.claim.report.run, change: { kind: "interrupt" } }, ctx),
				true,
			);

			const late = epochPlus(first, 5 * period + 31_000);
			const caught = await claim(late);
			assert.equal(caught.kind, "accepted");
			assert.equal(caught.claim.report.startedAt, late);
			assert.equal(
				(await read()).nextAt,
				epochPlus(first, 6 * period),
				"catch-up preserves the original interval phase",
			);
			assert.deepEqual(await claim(late), { kind: "missing" }, "no backlog of missed turns");
		});
		await asAdmin.activate(workflow, 1, false);
		assert.equal((await asAdmin.saved(workflow)).nextAt, NO_TIME);
	},
);

test(
	"the server timer fires an enabled one-minute schedule without a workflow view open",
	{ timeout: 15_000 },
	async (t) => {
		const { asAdmin, withStore } = await fixture(t);
		const graph = scheduleGraph(1);
		const early = await asAdmin.make("Earlier schedule to cancel", graph);
		const workflow = await asAdmin.make("Timer fires", graph);
		const clock = Date.now;
		let offset = 58_000;
		const backwards = t.mock.method(Date, "now", () => clock() - offset);
		try {
			await asAdmin.activate(early, 1);
			offset = 56_000;
			await asAdmin.activate(workflow, 1);
		} finally {
			backwards.mock.restore();
		}
		const due = (await asAdmin.saved(workflow)).nextAt;
		// Advancing the earliest slot wakes the runner after restoring Date.now; its real timer is about four seconds.
		await asAdmin.activate(early, 1, false);
		// Observe the store only until the server advances the slot. No client holds the workflow while it waits.
		await withStore((store, ctx) =>
			until(store.earliest, (at) => at === epochPlus(due, 60_000), withAbortSignal(AbortSignal.timeout(8_000), ctx)),
		);
		const run = await asAdmin.settled(workflow, 1);
		assert.deepEqual(
			[run.state, run.revision, run.source, result(run)],
			["succeeded", 1, "schedule", new Date(run.startedAt).toISOString()],
		);
		assert.ok(run.startedAt >= due);
		assert.equal((await asAdmin.saved(workflow)).nextAt, epochPlus(due, 60_000));
	},
);

test(
	"the real timer suspends a schedule whose approver was demoted, before claiming a run",
	{ timeout: 15_000 },
	async (t) => {
		const { server, admin, workspace, asAdmin, withStore } = await fixture(t, true);
		const modelAnswer = "Answer from the offline provider";
		const provider = await testModelProvider(server, { workspace, by: admin, script: [modelAnswer] }, context);
		const delegate = await person(server, { name: "Schedule approver", in: [workspace], role: "editor" }, context);
		const asDelegate = await signedIn(server, workspace, delegate);
		const graph = chain([
			{ kind: "trigger", mode: "schedule", everyMinutes: 1, id: "start", label: "Schedule" },
			{
				kind: "agent",
				id: "agent",
				label: "Offline model",
				prompt: "Return the test answer.",
				model: { provider, model: ids.model("faux-1"), thinking: "off" },
			},
			RESULT,
		]);
		const workflow = await asAdmin.make("Revoked schedule", graph);
		const early = await asAdmin.make("Earlier schedule to cancel", scheduleGraph(1));

		const before = await asAdmin.childSessions();
		const { run } = await asDelegate.runNow(workflow, 1);
		const control = await asDelegate.settled(workflow, 1);
		assert.deepEqual(
			[control.run, control.source, control.state, result(control)],
			[run, "manual", "succeeded", modelAnswer],
		);
		const sessions = await asAdmin.childSessions();
		assert.equal(sessions.length, before.length + 1, "the working agent step creates a session for the model call");

		await asAdmin.grant(workflow, delegate, "admin");
		const clock = Date.now;
		let offset = 58_000;
		const backwards = t.mock.method(Date, "now", () => clock() - offset);
		try {
			await asAdmin.activate(early, 1);
			offset = 56_000;
			await asDelegate.activate(workflow, 1);
		} finally {
			backwards.mock.restore();
		}
		const armed = await asAdmin.saved(workflow);
		const approvedSessions = await asAdmin.childSessions();
		assert.equal(
			approvedSessions.length,
			sessions.length + 1,
			"approval provisions the private automation session once",
		);
		assert.equal(armed.enabled, true);
		const due = armed.nextAt;
		await asAdmin.grant(workflow, delegate, "editor");
		assert.equal(await asDelegate.canManage(workflow), false);
		assert.ok(epochNow() < due, "the role must be withdrawn before the scheduled interval");
		await asAdmin.activate(early, 1, false);

		await Promise.all([
			withStore((store, ctx) =>
				until(store.earliest, (at) => at === NO_TIME || at > due, withAbortSignal(AbortSignal.timeout(8_000), ctx)),
			),
			sleep(Math.max(0, due - epochNow() + 25), withAbortSignal(t.signal, context)),
		]);
		assert.ok(epochNow() >= due);
		const saved = await asAdmin.saved(workflow);
		assert.deepEqual([saved.enabled, saved.nextAt], [false, NO_TIME]);
		assert.deepEqual(await asDelegate.history(workflow), [control], "revocation must not create even a failed run");
		// Approval reserved a single session; suspension must not provision a replacement.
		assert.deepEqual(
			await asAdmin.childSessions(),
			approvedSessions,
			"the suspended interval did not create another session",
		);
	},
);

test(
	"automatic agent calls and token rotations reuse one approved private session; archiving it suspends the webhook",
	{ timeout: 40_000 },
	async (t) => {
		const { admin, server, workspace, asAdmin, post } = await fixture(t, true);
		const provider = await testModelProvider(
			server,
			{ workspace, by: admin, script: ["fresh", "leaked history"] },
			context,
		);
		const graph = chain([
			{ kind: "trigger", mode: "webhook", id: "start", label: "Webhook" },
			{
				kind: "agent",
				id: "agent",
				label: "Worker",
				prompt: "Answer this event.",
				model: { provider, model: ids.model("faux-1"), thinking: "off" },
			},
			RESULT,
		]);
		const workflow = await asAdmin.make("Automated answers", graph);
		const before = await asAdmin.childSessions();
		let { token } = await asAdmin.activate(workflow, 1);
		const after = await asAdmin.childSessions();
		assert.equal(after.length, before.length + 1);
		const child = after.find((w) => !before.includes(w));
		assert.ok(child);
		for (let i = 0; i < 3; i++) {
			assert.equal((await post(workflow, token, `event-${i}`)).status, 202);
			const report = await asAdmin.settled(workflow, i + 1);
			assert.equal(report.state, "succeeded", JSON.stringify(report));
			assert.equal(result(report), "fresh", "each request uses a new conversation even when the session is reused");
			if (i === 1) ({ token } = await asAdmin.activate(workflow, 1));
		}
		assert.deepEqual(await asAdmin.childSessions(), after);
		const client = await server.client(admin, context);
		const archive = (archived: boolean) =>
			client.root(async (ctx) => {
				const holder = withTicks(await ctx.get(Workspace, { workspace }), "move");
				assert.ok(holder);
				await holder.archiveWorkspace({ workspace: child, archived }, ctx);
			}, context);
		await archive(true);
		assert.equal((await post(workflow, token, "after-archive")).status, 401);
		assert.equal((await asAdmin.saved(workflow)).enabled, false);
		await archive(false);
		assert.equal((await post(workflow, token, "after-restore")).status, 401);
		assert.deepEqual(await asAdmin.childSessions(), after);
		assert.equal((await asAdmin.history(workflow)).length, 3);
	},
);
