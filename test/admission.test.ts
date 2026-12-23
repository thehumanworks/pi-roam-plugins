import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	callerKeyOf,
	BACKGROUND_CONTEXT as context,
	sessionOf,
	until,
	Workspace,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { callerOf, makeThing, makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, person, testServer } from "@earendil-works/pi-roam/v1/testing";
import { WorkflowKind } from "../contract.ts";
import { chain } from "../examples.ts";
import { recordingProvider } from "./offline.ts";

const workflowDir = fileURLToPath(new URL("../", import.meta.url));

async function fixture(t: TestContext) {
	const dir = await realpath(await mkdtemp(join(tmpdir(), "pi-workflow-admission-")));
	const offline = await recordingProvider(dir);
	const server = await testServer({ plugins: [workflowDir, offline.provider] }, context);
	t.after(async () => {
		try {
			await server.close(context);
			assert.deepEqual(server.errors, []);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
	const admin = await owner(server, context);
	const by = { kind: "person", person: admin.person } as const;
	const { FauxModelProvider } = await import(pathToFileURL(join(offline.provider, "contract.ts")).href);
	const { workspace } = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const global = await things.pi({}, ctx);
		const { thing } = await makeThing(
			things,
			FauxModelProvider,
			{ workspace: global, name: "Offline", input: {}, by },
			ctx,
		);
		const model = { provider: thing as ProviderId, model: ids.model("faux-1"), thinking: "off" } as const;
		return makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace: global, name: "Admission", input: { location: null, model }, by },
			ctx,
		);
	}, context);
	const make = (name: string, mode: "webhook" | "manual") =>
		server.host.root(async (ctx) => {
			const graph = chain([
				{ kind: "trigger", id: "start", label: "Start", mode },
				{ kind: "agent", id: "wait", label: "Wait", prompt: name },
				{ kind: "agent", id: "next", label: "Next", prompt: "NEXT_STEP" },
				{ kind: "output", id: "result", label: "Result", format: "text" },
			]);
			const { thing } = await makeThing(
				await ctx.get(Things, {}),
				WorkflowKind,
				{ workspace, name, input: { graph }, by },
				ctx,
			);
			return thing;
		}, context);
	const events = async (kind: "request" | "aborted", count: number) => {
		const end = Date.now() + 10_000;
		for (;;) {
			const text = await readFile(offline.events, "utf8").catch((error: NodeJS.ErrnoException) => {
				if (error.code !== "ENOENT") throw error;
				return "";
			});
			const seen = text.split(`"kind":"${kind}"`).length - 1;
			if (seen >= count || Date.now() >= end) {
				assert.equal(seen, count, text);
				return text;
			}
			await sleep(30);
		}
	};
	return { server, admin, workspace, make, events, client: await server.client(admin, context) };
}

test("ten concurrent manual and webhook launches share eight slots in one session", { timeout: 60_000 }, async (t) => {
	const { server, workspace, client, make, events } = await fixture(t);
	await client.root(async (ctx) => {
		// Acquire all references and approvals before racing the launches, not workflow creation.
		const workflows = await Promise.all(
			Array.from({ length: 10 }, async (_, i) => {
				const name = `ADMISSION_${i}`;
				const thing = await make(name, "webhook");
				const held = withTicks(await ctx.get(WorkflowKind.contract, { workspace, thing }), "manage");
				assert.ok(held);
				const { token } = await held.automate({ enabled: true, revision: 1 }, ctx);
				assert.ok(token);
				const post = async () => {
					const response = await fetch(`http://127.0.0.1:${server.port}/nothumanwork.workflows/hooks/${thing}`, {
						method: "POST",
						body: "STALL_FOR_STOP",
						headers: {
							Authorization: `Bearer ${token}`,
							"Idempotency-Key": name,
							"Content-Type": "text/plain",
						},
						signal: AbortSignal.timeout(10_000),
					});
					await response.text();
					assert.ok(response.status === 202 || response.status === 429, `Webhook returned ${response.status}`);
					return response.status === 202;
				};
				const manual = async () => {
					try {
						await held.runNow({ revision: 1, event: "STALL_FOR_STOP", requestId: name }, ctx);
						return true;
					} catch (error) {
						assert.match(String(error), /busy/i);
						return false;
					}
				};
				return { name, held, post, manual };
			}),
		);
		// Hold three webhook slots so six same-turn RPCs race for at most five slots,
		// even if the competing HTTP delivery arrives after every RPC has committed.
		const hooks = await Promise.all(
			workflows.slice(0, 3).map(async (flow) => ({
				...flow,
				source: "webhook",
				accepted: await flow.post(),
			})),
		);
		assert.ok(hooks.every((flow) => flow.accepted));
		const contenders = await Promise.all(
			workflows.slice(3).map(async (flow, i) => {
				const source = i === 0 ? "webhook" : "manual";
				return { ...flow, source, accepted: await (source === "manual" ? flow.manual() : flow.post()) };
			}),
		);
		const results = [...hooks, ...contenders];
		const running = results.filter((row) => row.accepted);
		assert.equal(running.length, 8);
		const rejected = results.find((row) => !row.accepted);
		assert.ok(rejected);
		const log = await events("request", 8);
		for (const { name, held, accepted, source } of results) {
			assert.equal(log.includes(name), accepted, name);
			assert.deepEqual(
				held.history.value.map((run) => [run.source, run.state]),
				accepted ? [[source, "running"]] : [],
			);
		}
		assert.deepEqual(await Promise.all([rejected.manual(), rejected.post()]), [false, false]);
		const webhook = running.find((r) => r.source === "webhook");
		const manual = running.find((r) => r.source === "manual");
		assert.ok(webhook && manual);
		assert.equal(await webhook.post(), true, "a duplicate webhook succeeds even at capacity");
		assert.deepEqual(
			await manual.held.runNow({ revision: 1, event: "STALL_FOR_STOP", requestId: manual.name }, ctx),
			{ run: manual.held.history.value[0]?.run },
		);
		assert.equal(manual.held.history.value.length, 1);
		assert.equal(webhook.held.history.value.length, 1);
		await Promise.all(
			running.map(({ held }) => {
				const run = held.history.value[0];
				assert.ok(run);
				return held.cancel({ run: run.run }, ctx);
			}),
		);
		assert.doesNotMatch(await events("aborted", 8), /NEXT_STEP/);
		// Busy is not a receipt. The same delivery is admissible once the slots are free.
		assert.equal(await rejected.post(), true);
		await events("request", 9);
		const retry = rejected.held.history.value[0];
		assert.ok(retry);
		await rejected.held.cancel({ run: retry.run }, ctx);
		await events("aborted", 9);
	}, context);
});

test(
	"losing Workflow Run aborts the provider and skips the next step while session Send remains",
	{ timeout: 60_000 },
	async (t) => {
		const { server, workspace, client, make, events } = await fixture(t);
		const thing = await make("Revocation", "manual");
		const session = sessionOf(workspace);
		const guest = await person(server, { name: "Participant", in: [session], role: "participant" }, context);
		const party = { kind: "person", person: guest.person } as const;
		const checkSend = () =>
			server.host.root(async (ctx) => {
				const access = await ctx.get(SessionAccess, { session, callerKey: callerKeyOf(callerOf(party)) });
				const answer = await until(access.answer, (value) => value !== undefined, ctx);
				assert.ok(answer?.ticks.includes("send"));
			}, context);
		await checkSend();
		const actor = await server.client(guest, context);
		await actor.root(async (ctx) => {
			const held = await ctx.get(WorkflowKind.contract, { workspace, thing });
			const run = withTicks(held, "run");
			assert.ok(run);
			const { runNow } = run;
			const started = await runNow({ revision: 1, event: "STALL_FOR_STOP" }, ctx);
			assert.match(await events("request", 1), /STALL_FOR_STOP/);
			await client.root(async (adminCtx) => {
				const share = withTicks(await adminCtx.get(Workspace, { workspace }), "share");
				assert.ok(share);
				await share.setRole({ thing, party, role: "viewer" }, adminCtx);
			}, context);
			await checkSend();
			const read = withTicks(held, "read");
			assert.ok(read);
			const rows = await until(
				read.history,
				(rows) => rows[0]?.state === "failed",
				withAbortSignal(AbortSignal.timeout(8_000), ctx),
			);
			assert.equal(withTicks(held, "run"), undefined);
			// Even a callback captured while Run was still granted must not start a fresh attempt.
			await assert.rejects(runNow({ revision: 1, event: "AFTER_REVOKE" }, ctx), { code: "forbidden" });
			assert.equal(read.history.value.length, 1);
			assert.equal(rows[0]?.run, started.run);
			assert.match(rows[0]?.error ?? "", /permission.*withdrawn/i);
			assert.deepEqual(
				rows[0]?.steps.map((step) => step.state),
				["succeeded", "failed", "skipped", "skipped"],
			);
		}, context);
		assert.doesNotMatch(await events("aborted", 1), /NEXT_STEP/);
		await events("request", 1);
	},
);

test(
	"a client can leave at the launch and Stop receipts without stranding an agent call",
	{ timeout: 45_000 },
	async (t) => {
		const { server, admin, workspace, client, make, events } = await fixture(t);
		const thing = await make("Disconnected", "manual");
		const observer = await server.client(admin, context);
		const stopper = await server.client(admin, context);
		await observer.root(async (ctx) => {
			const held = withTicks(await ctx.get(WorkflowKind.contract, { workspace, thing }), "read");
			assert.ok(held);
			const deadline = withAbortSignal(AbortSignal.timeout(12_000), ctx);
			const running = until(held.history, (rows) => rows[0]?.state === "running", deadline);
			const launching = client
				.root(async (call) => {
					const run = withTicks(await call.get(WorkflowKind.contract, { workspace, thing }), "run");
					assert.ok(run);
					return run.runNow({ revision: 1, event: "STALL_FOR_STOP", requestId: "disconnected" }, call);
				}, deadline)
				.catch(() => null);
			const [started] = await running;
			assert.ok(started);
			await client.close(context);
			const ack = await launching;
			if (ack) assert.equal(ack.run, started.run);
			await events("request", 1);
			const cancelled = until(held.history, (rows) => rows[0]?.state === "cancelled", deadline);
			const stopping = stopper
				.root(async (call) => {
					const run = withTicks(await call.get(WorkflowKind.contract, { workspace, thing }), "run");
					assert.ok(run);
					return run.cancel({ run: started.run }, call);
				}, deadline)
				.catch(() => null);
			const [final] = await cancelled;
			await stopper.close(context);
			await stopping;
			assert.equal(final?.run, started.run);
			assert.doesNotMatch(await events("aborted", 1), /NEXT_STEP/);
			assert.equal(held.history.value.length, 1);
			assert.equal(held.history.value[0]?.state, "cancelled");
		}, context);
	},
);
