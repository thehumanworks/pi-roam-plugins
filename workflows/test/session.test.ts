import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	type Ctx,
	callerKeyOf,
	BACKGROUND_CONTEXT as context,
	epochNow,
	type PiRoamPrincipal,
	type Reference,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { callerOf, makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	DESKTOP,
	ids,
	openPage,
	owner,
	type PagePerson,
	PHONE,
	person,
	refused,
	type TestServer,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import { HISTORY_LIMIT, type StepSession, type WorkflowId, WorkflowKind, WorkflowsApp } from "../contract.ts";
import { chain } from "../examples.ts";
import { WorkflowStore } from "../store.ts";
import { recordingProvider } from "./offline.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const SLOW = "STREAM_SLOWLY a poem about the moon.";

async function offline(t: TestContext) {
	const dir = await realpath(await mkdtemp(join(tmpdir(), "pi-workflow-session-")));
	t.after(() => rm(dir, { recursive: true, force: true }));
	return recordingProvider(dir);
}

async function poem(server: TestServer, by: PagePerson, provider: string) {
	const { FauxModelProvider } = await import(pathToFileURL(join(provider, "contract.ts")).href);
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const workspace = await things.pi({}, ctx);
		const source = { kind: "person", person: by.person } as const;
		const { thing: model } = await makeThing(
			things,
			FauxModelProvider,
			{ workspace, by: source, name: "Offline", input: {} },
			ctx,
		);
		const graph = chain([
			{ kind: "trigger", id: "start", label: "Manual start", mode: "manual" },
			{ kind: "input", id: "input", label: "Text input", type: "text", text: SLOW },
			{
				kind: "agent",
				id: "agent",
				label: "Poet",
				prompt: "",
				model: { provider: model as ProviderId, model: ids.model("faux-thinking"), thinking: "low" },
			},
			{ kind: "output", id: "result", label: "Result", format: "text" },
		]);
		const { thing } = await makeThing(
			things,
			WorkflowKind,
			{ workspace, by: source, name: "Poem", input: { graph } },
			ctx,
		);
		return { workspace, thing };
	}, context);
}

const input = (text: string) => ({ revision: 1, inputs: [{ id: "input", type: "text" as const, text }] });

it(
	"links a running step to its own Durable conversation, for the person who ran it",
	{ timeout: 150_000 },
	async (t) => {
		const fixture = await offline(t);
		let server = await testServer({ plugins: [root, fixture.provider] }, context);
		t.after(async () => {
			await server.close(context);
			assert.deepEqual(server.errors, []);
		});
		const author = await owner(server, context);
		const place = await poem(server, author, fixture.provider);
		const as = async <T>(by: PagePerson, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
			(await server.client(by, context)).root(fn, context);
		const hold = async (ctx: Ctx<PiRoamPrincipal>, at: { workspace: WorkspaceId; thing: WorkflowId } = place) => {
			const run = withTicks(await ctx.get(WorkflowKind.contract, at), "run");
			assert.ok(run);
			return run;
		};
		const store = <T>(fn: (store: Reference<typeof WorkflowStore>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
			server.host.root(async (ctx) => fn(await ctx.get(WorkflowStore, {}), ctx), context);

		const link = await as(author, async (ctx) => {
			const held = await hold(ctx);
			const { run } = await held.runNow(input(SLOW), ctx);
			const [found] = await until(held.sessions, (links) => links.length > 0, within("a link", ctx));
			assert.ok(found);
			assert.deepEqual([found.run, found.step], [run, "agent"]);
			// The link arrives while the step works, and the same conversation then streams what the model writes.
			const running = held.history.value.find((r) => r.run === run);
			assert.equal(running?.steps.find((s) => s.id === "agent")?.state, "running");
			const conversation = withTicks(
				await ctx.get(AgentConversation, { session: found.session, conversation: found.conversation }),
				"read",
			);
			assert.ok(conversation);
			const texts = (view: unknown) => JSON.stringify(view as ConversationView | null);
			const partial = await until(
				conversation.view,
				(view) => texts(view).includes("FIRST_THOUGHT"),
				within("live thinking", ctx),
			);
			assert.ok(!texts(partial).includes("LAST_LINE"));
			await until(conversation.view, (view) => texts(view).includes("LAST_LINE"), within("the answer", ctx));
			const done = await until(
				held.history,
				(runs) => runs.some((r) => r.run === run && r.state !== "running"),
				within("the run", ctx),
			);
			assert.equal(done[0]?.state, "succeeded");
			// Only the address is workflow data. The prompt, thinking and answer stay in the session.
			assert.deepEqual(Object.keys(found).sort(), ["conversation", "run", "session", "step"]);
			assert.ok(!JSON.stringify(done).includes("FIRST_THOUGHT"));
			return found;
		});

		// A finished step, or another workflow's, cannot be pointed at a different conversation.
		await store(async (held, ctx) => {
			const other = { ...link, conversation: "9999" as StepSession["conversation"] };
			assert.equal(await held.link({ workflow: place.thing, session: other }, ctx), false);
		});

		const guest = await person(server, { name: "Guest", in: [] }, context);
		await as(author, async (ctx) => {
			const scope = withTicks(await ctx.get(Workspace, { workspace: place.workspace }), "share");
			assert.ok(scope);
			await scope.setRole(
				{ thing: place.thing, party: { kind: "person", person: guest.person }, role: "editor" },
				ctx,
			);
		});
		await as(guest, async (ctx) => {
			const held = await hold(ctx);
			assert.deepEqual([held.history.value, held.sessions.value], [[], []]);
			await refused(
				ctx.get(AgentConversation, { session: link.session, conversation: link.conversation }),
				"forbidden",
			);
		});

		// Durable keeps the transcript, and the table keeps its address, over a restart.
		server = await server.restart(context);
		await as(author, async (ctx) => {
			const held = await hold(ctx);
			assert.deepEqual(held.sessions.value, [link]);
			const conversation = withTicks(
				await ctx.get(AgentConversation, { session: link.session, conversation: link.conversation }),
				"read",
			);
			assert.ok(conversation);
			const view = await until(conversation.view, (value) => value !== undefined, within("the transcript", ctx));
			const kinds = (view as ConversationView).entries.map((entry) => entry.kind);
			assert.ok(kinds.includes("pi.user") && kinds.includes("pi.assistant"), kinds.join());

			// Two runs of one step are two conversations. A stopped step keeps what it had written.
			const { run } = await held.runNow(input("STALL_FOR_STOP"), ctx);
			const links = await until(held.sessions, (all) => all.length === 2, within("the second link", ctx));
			const second = links.find((one) => one.run === run);
			assert.ok(second);
			assert.notDeepEqual([second.session, second.conversation], [link.session, link.conversation]);
			await held.cancel({ run }, ctx);
			await until(held.history, (runs) => runs[0]?.state === "cancelled", within("the stop", ctx));
			assert.equal(held.sessions.value.length, 2);
		});
		await store(async (held, ctx) => {
			await held.forget({ workflow: place.thing }, ctx);
			const owned = { workflow: place.thing, owner: `person:${author.person}` as never };
			assert.deepEqual((await held.sessions.own.page(owned, 10, ctx)).items, []);
		});
	},
);

it("keeps session links exactly as long as the runs they belong to", { timeout: 120_000 }, async (t) => {
	const server = await testServer({ plugins: [root] }, context);
	t.after(() => server.close(context));
	const author = await owner(server, context);
	const graph = chain([
		{ kind: "trigger", id: "start", label: "Start", mode: "manual" },
		{ kind: "agent", id: "agent", label: "Agent", prompt: "Not sent" },
		{ kind: "output", id: "result", label: "Result", format: "text" },
	]);
	await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const workspace = await things.pi({}, ctx);
		const by = { kind: "person", person: author.person } as const;
		const { thing: workflow } = await makeThing(
			things,
			WorkflowKind,
			{ workspace, by, name: "Links", input: { graph } },
			ctx,
		);
		const store = await ctx.get(WorkflowStore, {});
		const begin = async () => {
			const receipt = await store.begin(
				{ workflow, now: epochNow(), request: { kind: "manual", by, workspace, launch: { revision: 1 } } },
				ctx,
			);
			assert.equal(receipt.kind, "accepted");
			return receipt.kind === "accepted" ? receipt.claim.report.run : "";
		};
		const link = (run: string, step: string) =>
			store.link(
				{
					workflow,
					session: { run, step, session: ids.session("s"), conversation: "2" as StepSession["conversation"] },
				},
				ctx,
			);
		const runs: string[] = [];
		for (let i = 0; i < 60; i++) {
			const run = await begin();
			runs.push(run);
			assert.equal(await link(run, "agent"), false, "not before the step starts");
			await store.update({ workflow, run, change: { kind: "start", id: "start" } }, ctx);
			assert.equal(await link(run, "start"), false, "only for an agent step");
			await store.update({ workflow, run, change: { kind: "finish", id: "start" } }, ctx);
			await store.update({ workflow, run, change: { kind: "start", id: "agent" } }, ctx);
			// A link can be written before or after its step ends, and only the first counts.
			if (i % 2) assert.equal(await link(run, "agent"), true);
			await store.update({ workflow, run, change: { kind: "cancel" } }, ctx);
			assert.equal(await link(run, "agent"), i % 2 === 0);
			assert.equal(await link(run, "agent"), false, "never replaced");
		}
		const own = { workflow, owner: callerKeyOf(callerOf(by)) };
		const kept = (await store.runs.own.page(own, 100, ctx)).items.map((row) => row.run);
		const linked = (await store.sessions.own.page(own, 100, ctx)).items.map((row) => row.run);
		assert.deepEqual(kept, runs.slice(-kept.length).reverse());
		assert.deepEqual(linked, kept);
		await (await server.client(author, context)).root(async (page) => {
			const read = withTicks(await page.get(WorkflowKind.contract, { workspace, thing: workflow }), "read");
			assert.ok(read);
			assert.equal(read.history.value.length, HISTORY_LIMIT);
			assert.deepEqual(
				read.sessions.value.map((one) => one.run),
				read.history.value.map((one) => one.run),
			);
		}, context);
	}, context);
});

for (const [device, viewport] of [
	["desktop", DESKTOP],
	["phone", PHONE],
] as const) {
	it(
		`${device}: shows a plain status until the live session is opened`,
		{ skip: BROWSER_SKIP, timeout: 150_000 },
		async (t) => {
			const phone = device === "phone";
			const fixture = await offline(t);
			const page = await openPage({ plugins: [root, fixture.provider], as: owner, viewport }, context);
			t.after(() => page.close(context));
			const { browser: b, server } = page;
			await poem(server, page.as, fixture.provider);
			const shot = async (name: string) => {
				if (process.env.WF_SHOTS) await b.screenshot(`${process.env.WF_SHOTS}/session-${device}-${name}.png`);
			};
			const at = async (selector: string) => {
				await b.settled(selector);
				await b.click(selector);
			};
			const launch = async (text: string) => {
				await at("[data-run]:not(:disabled)");
				await b.settled("[data-run-input=input]");
				await b.evaluate("document.querySelector('[data-run-input=input]').select()");
				await b.call("Input.insertText", { text });
				await at("[data-launch]");
			};
			try {
				await page.open(`/?app=${WorkflowsApp}`);
				await at("[data-workflow-row]");
				await launch(SLOW);
				await b.wait("document.querySelector('[data-runs] [data-session-toggle=agent]')");
				// The default: words for the state, and none of the session.
				assert.match(await b.text("[data-runs]"), /Poet\s*Running/);
				assert.equal(await b.evaluate("!!document.querySelector('[data-session-stream]')"), false);
				await shot("status");
				// Not `settled`: the mark of a working agent moves until the run ends.
				await b.click("[data-runs] [data-session-toggle=agent]");
				await b.wait("/FIRST_THOUGHT/.test(document.querySelector('[data-session-stream]')?.textContent)");
				await shot("thinking-live");
				await b.wait("document.querySelector('[data-session-stream]')?.textContent.includes('FIRST_LINE')");
				assert.ok(
					!(await b.text("[data-session-stream]")).includes("LAST_LINE"),
					"the answer shows as it is written",
				);
				assert.match(await b.text("[data-watching=agent]"), /Running/);
				assert.ok((await b.text("[data-session-stream]")).includes(SLOW), "the prompt that was sent is shown");
				await shot("live");
				if (!phone) {
					// The same toggle on the card, and closing it never stops the run. The canvas stays where it is, so
					// a second press in the same place cannot land on another step's control.
					const card = "[data-workflow-node=agent] [data-session-toggle]";
					const place = await b.box("[data-workflow-node=agent]");
					await b.click(`${card}[aria-expanded=true]`);
					await b.wait("!document.querySelector('[data-session-stream]')");
					assert.deepEqual(await b.box("[data-workflow-node=agent]"), place);
					await b.click(`${card}[aria-expanded=false]`);
					await b.wait("document.querySelector('[data-session-stream]')");
					assert.deepEqual(await b.box("[data-workflow-node=agent]"), place);
				}
				await b.wait("document.querySelector('[data-session-stream]')?.textContent.includes('LAST_LINE')");
				await b.wait("document.querySelector('[data-watching=agent]')?.textContent.includes('Succeeded')");
				await shot("done");
				// The agent's thinking opens in full, over the transcript or in Pi's own sheet on a phone.
				await b.wait(
					"[...document.querySelectorAll('[data-session-stream] button')].some((n) => /Thought/.test(n.textContent))",
				);
				const line =
					"[...document.querySelectorAll('[data-session-stream] button')].find((n) => /Thought/.test(n.textContent))";
				await b.evaluate(`${line}.${phone ? "click" : "focus"}()`);
				if (!phone) await b.enter();
				await b.settled("[data-transcript-steps]");
				await b.wait(
					"document.querySelector('[data-transcript-steps]').textContent.includes('thought')||document.querySelector('[data-transcript-steps]').textContent.includes('Thought')",
				);
				await shot("thinking");
				// Pi's rule for stacked sheets: Close leaves the top one, Back leaves them all.
				if (phone) await b.evaluate("[...document.querySelectorAll('[data-sheet-close]')].at(-1).click()");
				else await at("[data-session-back]");
				await b.wait("!document.querySelector('[data-transcript-steps]')");
				if (!phone) {
					// By keyboard: focus follows each view and returns to where it was.
					const focused = (test: string) => b.wait(`document.activeElement?.${test}`);
					await focused("textContent.includes('Thought')");
					await b.enter();
					await focused("hasAttribute('data-session-back')");
					await b.enter();
					await focused("textContent.includes('Thought')");
					await b.evaluate("document.querySelector('[data-session-close]').focus()");
					await b.enter();
					await focused("matches('[data-runs] [data-session-toggle=agent]')");
					await b.enter();
					await focused("hasAttribute('data-session-close')");
				}
				await at("[data-session-close]");
				await b.settled("[data-result=result]");
				assert.ok((await b.text("[data-result=result]")).includes("LAST_LINE"));
				// It stays available for a finished step.
				await at("[data-runs] [data-session-toggle=agent]");
				await b.wait("document.querySelector('[data-session-stream]')?.textContent.includes('LAST_LINE')");
				assert.equal(await b.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
				if (phone) await b.evaluate("history.back()");
				else await at("[data-session-close]");
				await b.wait("!document.querySelector('[data-session-stream]')");

				// A tool the model asks for is part of the stream too, even when the step refuses it.
				if (phone) await b.wait("!document.querySelector('[data-runs]')");
				else await at("[aria-label='Close history']");
				await launch("TRY_A_TOOL");
				await b.wait("document.querySelector('[data-outcome=failed]')");
				await at("[data-runs] [data-session-toggle=agent]");
				await b.wait(
					"/bash|printf|command/i.test(document.querySelector('[data-session-stream]')?.textContent ?? '')",
				);
				await shot("tool");
				assert.deepEqual([b.errors, b.warnings], [[], []]);
			} catch (error) {
				await shot("failure");
				console.error(b.errors, b.warnings, await b.evaluate("document.body.innerText.slice(0,900)"));
				throw error;
			}
		},
	);
}

it(
	"never moves an open session to another run when its own leaves the history",
	{ skip: BROWSER_SKIP, timeout: 150_000 },
	async (t) => {
		const fixture = await offline(t);
		const page = await openPage({ plugins: [root, fixture.provider], as: owner, viewport: DESKTOP }, context);
		t.after(() => page.close(context));
		const { browser: b, server } = page;
		const place = await poem(server, page.as, fixture.provider);
		await (await server.client(page.as, context)).root(async (ctx) => {
			const run = withTicks(await ctx.get(WorkflowKind.contract, place), "run");
			assert.ok(run);
			const go = async (text: string) => {
				const started = await run.runNow(input(text), ctx);
				return started.run;
			};
			const ended = (id: string) =>
				until(run.history, (all) => all[0]?.run === id && all[0].state !== "running", within("a run", ctx));
			await ended(await go("THE_WATCHED_RUN"));
			await page.open(`/?app=${WorkflowsApp}`);
			await b.click("[data-workflow-row]");
			await b.click("[data-history]");
			// Choosing it by hand is what a person does before opening its session.
			await b.click("[data-runs] [data-session-toggle=agent]");
			await b.wait("document.querySelector('[data-session-stream]')?.textContent.includes('THE_WATCHED_RUN')");
			for (let i = 1; i < HISTORY_LIMIT; i++) await ended(await go(`RUN_${i}`));
			assert.ok(
				(await b.text("[data-session-stream]")).includes("THE_WATCHED_RUN"),
				"still in the history: still shown",
			);
			const last = await go("STALL_FOR_STOP");
			await until(run.sessions, (all) => all.some((one) => one.run === last), within("the last link", ctx));
			await b.wait(
				"!document.querySelector('[data-session-stream]') && document.querySelector('[data-outcome=running]')",
			);
			assert.equal(await b.evaluate("!!document.querySelector('[data-watching]')"), false);
			await run.cancel({ run: last }, ctx);
		}, context);
		assert.deepEqual([b.errors, b.warnings], [[], []]);
	},
);
