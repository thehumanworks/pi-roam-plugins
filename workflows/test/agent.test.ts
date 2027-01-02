import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	type Ctx,
	callerKeyOf,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	sessionOf,
	until,
	Workspace,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { callerOf, makeThing, makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, person, refused, testServer } from "@earendil-works/pi-roam/v1/testing";
import { createAgentRunner } from "../agent.server.ts";
import { WorkflowAgent } from "../own.ts";
import type { Invocation } from "../schema.ts";
import { recordingProvider } from "./offline.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM0WXeKgYGBiQEMABOkAbCkzaqoAAAAAElFTkSuQmCC";
const workflowDir = fileURLToPath(new URL("../", import.meta.url));

function input(text: string, extras: Partial<Invocation["node"]> = {}, images: Invocation["images"] = []): Invocation {
	return { node: { id: "step", kind: "agent", label: "Summarize", prompt: text, ...extras }, text, images };
}

test("workflow agents through the real Pi server and offline provider", { timeout: 200_000 }, async (t) => {
	const dir = await realpath(await mkdtemp(join(tmpdir(), "pi-workflow-agent-")));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const fixture = await recordingProvider(dir);
	const server = await testServer({ plugins: [workflowDir, fixture.provider] }, context);
	t.after(() => server.close(context));
	const admin = await owner(server, context);
	const host = <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) => server.host.root(fn, context);
	const by = { kind: "person", person: admin.person } as const;
	const global = await host(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx));
	const { FauxModelProvider } = await import(pathToFileURL(join(fixture.provider, "contract.ts")).href);
	const { thing: providerThing } = await host(async (ctx) =>
		makeThing(
			await ctx.get(Things, {}),
			FauxModelProvider,
			{ workspace: global, name: "Offline", input: { script: ["default"] }, by },
			ctx,
		),
	);
	const provider = providerThing as ProviderId;
	const defaultModel = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const { thing: secondProvider } = await host(async (ctx) =>
		makeThing(
			await ctx.get(Things, {}),
			FauxModelProvider,
			{ workspace: global, name: "Alternate", input: { script: ["override"] }, by },
			ctx,
		),
	);
	const override = {
		provider: secondProvider as ProviderId,
		model: ids.model("faux-thinking"),
		thinking: "low",
	} as const;
	const { workspace: project } = await host(async (ctx) =>
		makeWorkspace(
			await ctx.get(Things, {}),
			Project,
			{
				workspace: global,
				name: "Workflow test",
				input: { folder: ids.folder(dir), model: defaultModel },
				by,
			},
			ctx,
		),
	);
	const { workspace } = await host(async (ctx) =>
		makeWorkspace(
			await ctx.get(Things, {}),
			SessionWorkspace,
			{ workspace: project, name: "Existing chat", input: { model: defaultModel }, by },
			ctx,
		),
	);
	const session = sessionOf(workspace);
	async function sessionAgent(session: typeof workspace, ctx: Ctx<PiRoamPrincipal>) {
		const access = await ctx.get(SessionAccess, {
			session: sessionOf(session),
			callerKey: callerKeyOf(callerOf(by)),
		});
		const answer = await until(access.answer, (value) => value !== undefined, ctx);
		assert.ok(answer);
		return ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
	}
	const events = () =>
		readFile(fixture.events, "utf8").catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return "";
			throw error;
		});

	await t.test(
		"uses the chosen and default models in fresh conversations without touching the existing chat",
		async () => {
			const guest = await person(server, { name: "Can send", in: [session], role: "participant" }, context);
			await host(async (ctx) => {
				const ask = createAgentRunner(session, { kind: "person", person: guest.person }, "chat", ctx);
				assert.equal(
					await ask(
						input("FIRST_PROMPT_FROM_FILE", { system: "SYSTEM_ONLY_TEST", model: override }, [
							{ mimeType: "image/png", data: PNG },
						]),
					),
					"Answered by faux-thinking",
				);
				assert.equal(await ask(input("SECOND_FRESH_PROMPT")), "Answered by faux-1");
				const main = await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN });
				assert.deepEqual(await main.entries?.({ limit: 20 }, ctx), { items: [], more: false });
				const agent = await sessionAgent(workspace, ctx);
				assert.deepEqual(await until(agent.model, () => true, ctx), defaultModel);
				const archived = await agent.archivedSubagents.watch(ctx);
				assert.equal(archived.value.rows.length, 1);
				const empty = archived.value.rows[0];
				assert.ok(empty);
				const registration = await ctx.get(AgentConversation, { session, conversation: empty.conversation });
				assert.deepEqual(await registration.entries?.({ limit: 20 }, ctx), { items: [], more: false });
				await archived.stop();
			});
			const lines = (await events()).trim().split("\n");
			assert.equal(lines.length, 2);
			assert.match(lines[0] ?? "", /"role":"system".*SYSTEM_ONLY_TEST/);
			assert.match(lines[0] ?? "", /"role":"user".*FIRST_PROMPT_FROM_FILE.*image\/png/);
			assert.match(lines[0] ?? "", /"thinking":"low"/);
			assert.doesNotMatch(lines[1] ?? "", /SYSTEM_ONLY_TEST|FIRST_PROMPT_FROM_FILE/);
		},
	);

	await t.test(
		"uses its own worker for a Global agent; creates one private session for a non-session person run",
		async () => {
			await host(async (ctx) => {
				const asAgent = createAgentRunner(global, { kind: "agent", session }, "global-agent", ctx);
				assert.equal(await asAgent(input("IN_OWN_WORKER")), "Answered by faux-1");
				const ask = createAgentRunner(project, by, "private-run", ctx);
				assert.equal(await ask(input("ONE_PRIVATE_STEP")), "Answered by faux-1");
				assert.equal(await ask(input("OTHER_PRIVATE_STEP", { model: override })), "Answered by faux-thinking");
				const parent = await ctx.get(Workspace, { workspace: project });
				const { rows } = await until(parent.children, ({ rows }) => rows.length >= 2, ctx);
				assert.equal(rows.length, 2);
				const created = rows.find((row) => row.workspace !== session);
				assert.ok(created);
				const child = await ctx.get(Workspace, { workspace: created.workspace });
				const info = await until(child.info, () => true, ctx);
				assert.ok(info.present && info.private);

				const explicit = createAgentRunner(project, by, "explicit-run", ctx);
				assert.equal(await explicit(input("FIRST_EXPLICIT", { model: override })), "Answered by faux-thinking");
				assert.equal(await explicit(input("PRIVATE_DEFAULT")), "Answered by faux-1");
				const lastTwo = (await events()).trim().split("\n").slice(-2);
				assert.match(lastTwo[0] ?? "", /"account":"override".*FIRST_EXPLICIT/);
				assert.match(lastTwo[1] ?? "", /"account":"default".*PRIVATE_DEFAULT/);
				const all = await until(parent.children, ({ rows }) => rows.length >= 3, ctx);
				assert.equal(all.rows.length, 3);
				const newest = all.rows.find((row) => row.workspace !== session && row.workspace !== created.workspace);
				assert.ok(newest);
				const agent = await sessionAgent(newest.workspace, ctx);
				assert.deepEqual(await until(agent.model, () => true, ctx), defaultModel);
				const archived = await agent.archivedSubagents.watch(ctx);
				assert.equal(archived.value.rows.length, 1);
				await archived.stop();
			});
		},
	);

	await t.test("a slow, failed or refused session link never costs the step its answer", async () => {
		await host(async (ctx) => {
			const ask = createAgentRunner(session, by, "links", ctx);
			const seen: string[] = [];
			assert.equal(
				await ask(input("LINKED"), async (link) => {
					seen.push(link.session, link.conversation);
				}),
				"Answered by faux-1",
			);
			assert.equal(seen[0], session);
			const linked = await ctx.get(AgentConversation, { session, conversation: seen[1] as typeof ROOT_MAIN });
			assert.match(JSON.stringify(await linked.entries?.({ limit: 20 }, ctx)), /LINKED/);

			const began = performance.now();
			assert.equal(await ask(input("STALLED_LINK"), () => new Promise(() => {})), "Answered by faux-1");
			assert.ok(performance.now() - began < 5_000);
			assert.equal(
				await ask(input("BROKEN_LINK"), async () => {
					throw new Error("The store is away.");
				}),
				"Answered by faux-1",
			);
			// A step that never got a conversation has nothing to link.
			const never = async () => assert.fail("no conversation was opened");
			await assert.rejects(
				ask(input("DENIED", { model: { ...override, model: ids.model("missing-model") } }), never),
				/model is not available/,
			);

			// The worker's own contract: either order, a repeat, a finished attempt and an ended caller all settle.
			const agent = await ctx.get(WorkflowAgent, { session });
			const reply = await agent.run({ attempt: "run-first", input: input("RUN_FIRST") }, ctx);
			assert.equal(reply.kind, "answered");
			const late = await agent.opened({ attempt: "run-first" }, ctx);
			assert.ok(late);
			assert.equal(await agent.opened({ attempt: "run-first" }, ctx), late);
			// However many attempts finish meanwhile, one that is still to come keeps its observer.
			const pending = agent.opened({ attempt: "run-last" }, ctx);
			const missing = input("DENIED", { model: { ...override, model: ids.model("missing-model") } });
			await Promise.all(
				Array.from({ length: 70 }, (_, i) => agent.run({ attempt: `denied-${i}`, input: missing }, ctx)),
			);
			assert.equal((await agent.run({ attempt: "run-last", input: input("RUN_LAST") }, ctx)).kind, "answered");
			assert.ok(await pending);
			const gone = new AbortController();
			const waiting = agent.opened({ attempt: "never-run" }, withAbortSignal(gone.signal, ctx));
			gone.abort();
			await assert.rejects(waiting);
		});
	});

	await t.test("a step override does not invent a default for a private session", async () => {
		await host(async (ctx) => {
			const { workspace: empty } = await makeWorkspace(
				await ctx.get(Things, {}),
				Project,
				{ workspace: global, name: "No model", input: { folder: ids.folder(dir), model: null }, by },
				ctx,
			);
			const ask = createAgentRunner(empty, by, "no-default", ctx);
			assert.equal(await ask(input("OVERRIDE_ONLY", { model: override })), "Answered by faux-thinking");
			await assert.rejects(ask(input("NO_DEFAULT")), /configure a default model/);
		});
		assert.doesNotMatch(await events(), /NO_DEFAULT/);
	});

	await t.test(
		"inherits session tools and project location across model choices and continues after tool use",
		async () => {
			await host(async (ctx) => {
				const ask = createAgentRunner(session, by, "tools", ctx);
				assert.equal(await ask(input("TRY_A_TOOL")), "Tool succeeded");
				assert.equal(
					await ask(input("TRY_A_TOOL", { model: override, system: "Use the shell." })),
					"Tool succeeded",
				);
			});
			const requests = (await events())
				.split("\n")
				.filter((line) => line.includes("TRY_A_TOOL"))
				.map((line) => JSON.parse(line));
			assert.equal(requests.length, 4);
			for (const request of requests) {
				assert.ok(request.tools.some((tool: { name: string }) => tool.name === "bash"));
			}
			for (const request of [requests[1], requests[3]]) {
				const result = request.messages.find((message: { role: string }) => message.role === "toolResult");
				assert.ok(JSON.stringify(result).includes(dir));
			}
		},
	);

	await t.test("fails closed on missing access, direct RPC, model or image errors", async () => {
		const viewer = await person(server, { name: "Read only", in: [session, project], role: "viewer" }, context);
		const personSource = { kind: "person", person: viewer.person } as const;
		await (await server.client(viewer, context)).root(async (ctx) => {
			await refused(ctx.get(WorkflowAgent, { session }), "forbidden");
		}, context);
		await host(async (ctx) => {
			await assert.rejects(
				createAgentRunner(session, personSource, "denied-chat", ctx)(input("DENIED")),
				/cannot send/,
			);
			await assert.rejects(
				createAgentRunner(project, personSource, "denied-project", ctx)(input("DENIED")),
				/cannot start a Pi session/,
			);
			const ask = createAgentRunner(session, by, "invalid", ctx);
			await assert.rejects(
				ask(input("DENIED", {}, [{ mimeType: "image/png", data: "aGVsbG8=" }])),
				/image is invalid/,
			);
			await assert.rejects(
				ask(input("DENIED", { model: { ...override, model: ids.model("missing-model") } })),
				/model is not available/,
			);
			await assert.rejects(
				ask(input("DENIED", {}, [{ mimeType: "image/png", data: PNG }])),
				/does not accept images/,
			);
			await assert.rejects(ask(input("RETURN_LONG_TEXT")), /response is too long/);
			await assert.rejects(
				ask(input("FAIL_PRIVATELY")),
				(error: Error) => !error.message.includes("FIXTURE_RAW_PROVIDER_DETAIL"),
			);
		});
		assert.doesNotMatch(await events(), /DENIED/);
	});

	await t.test("aborts the in-flight provider when the server run context stops", async () => {
		const controller = new AbortController();
		const stopped = assert.rejects(
			server.host.root(
				(ctx) => createAgentRunner(session, by, "stop", ctx)(input("STALL_FOR_STOP")),
				withAbortSignal(controller.signal, context),
			),
			/stopped|aborted/i,
		);
		await eventually(async () => (await events()).includes("STALL_FOR_STOP"));
		controller.abort(new Error("aborted by test"));
		await stopped;
		await eventually(async () => (await events()).includes('"kind":"aborted"'));
	});

	await t.test("aborts the in-flight provider when the actor loses session Send", async () => {
		const guest = await person(
			server,
			{ name: "Can send until revoked", in: [session], role: "participant" },
			context,
		);
		const source = { kind: "person", person: guest.person } as const;
		const stopped = assert.rejects(
			host((ctx) => createAgentRunner(session, source, "revoked", ctx)(input("STALL_FOR_STOP revoked"))),
			/cannot send/,
		);
		await eventually(async () => (await events()).includes("STALL_FOR_STOP revoked"));
		await (await server.client(admin, context)).root(async (ctx) => {
			const place = await ctx.get(Workspace, { workspace });
			await until(place.info, () => true, ctx);
			const share = withTicks(place, "share");
			assert.ok(share);
			await share.unsetRole({ party: source }, ctx);
		}, context);
		await stopped;
		await eventually(async () => (await events()).split('"kind":"aborted"').length === 3);
	});
	await t.test("a hard worker restart abandons the in-flight generation without replaying the prompt", async () => {
		const { workspace: isolated } = await host(async (ctx) =>
			makeWorkspace(
				await ctx.get(Things, {}),
				SessionWorkspace,
				{ workspace: project, name: "Crash test", input: { model: defaultModel }, by },
				ctx,
			),
		);
		const target = sessionOf(isolated);
		const interrupted = assert.rejects(
			host((ctx) => {
				const ask = createAgentRunner(isolated, by, "interrupted", ctx);
				return ask(input("STALL_FOR_STOP CRASH_ONCE", { model: override }));
			}),
		);
		await eventually(async () => (await events()).includes("CRASH_ONCE"));
		// Kill only our test server's disposable child, so no RPC cleanup or finally can run there.
		const worker = (await server.workers(context))[target];
		assert.ok(worker?.status === "running" && worker.pid > 1 && worker.pid !== process.pid);
		process.kill(worker.pid, "SIGKILL");
		await interrupted;
		await host(async (ctx) => {
			const ask = createAgentRunner(isolated, by, "fresh", ctx);
			assert.equal(await ask(input("CHECK_AFTER_CRASH")), "Answered by faux-1");
			const main = await ctx.get(AgentConversation, { session: target, conversation: ROOT_MAIN });
			assert.deepEqual(await main.entries?.({ limit: 20 }, ctx), { items: [], more: false });
		});
		const records = await events();
		assert.match(records, /"kind":"recovered","status":"aborted"/);
		assert.equal(records.split("CRASH_ONCE").length, 2);
	});
});

async function eventually(test: () => Promise<boolean>): Promise<void> {
	const end = Date.now() + 45_000;
	while (!(await test())) {
		if (Date.now() >= end) assert.fail("Timed out waiting for the offline provider");
		await sleep(30);
	}
}
