// Tasks on a real server with a model that answers from a script: what a run is in a place and in a chat, who may do
// what, and what the scheduler does with runs due, missed and still going.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	epochNow,
	epochPlus,
	type PiRoamPrincipal,
	type SessionId,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, ROOT_MAIN, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner,
	type PagePerson,
	person,
	refused,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { type Run, type RunNote, RunNoteEntry, type TaskId, type TaskInput, TaskKind } from "../contract.ts";
import { TaskRunner } from "../runner.ts";
import { TaskStore } from "../store.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const HOURLY = { kind: "cron", expression: "0 * * * *", timeZone: "Europe/London" } as const;

let t: TestServer;
let folder: string;
let ann: PagePerson;
let home: WorkspaceId;

beforeEach(async () => {
	folder = await realpath(await mkdtemp(join(tmpdir(), "scheduled-")));
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	ann = await owner(t, context);
	home = await asServer(async (ctx) => {
		const things = await ctx.get(Things, {});
		const args = { workspace: await things.pi({}, ctx), name: "Home", input: { folder: ids.folder(folder) } };
		return (await makeWorkspace(things, Project, { ...args, by: { kind: "person", person: ann.person } }, ctx))
			.workspace;
	});
	const provider = await testModelProvider(t, { workspace: home, by: ann, script: ["All quiet."] }, context);
	model = { provider, model: ids.model("faux-1"), thinking: "off" };
});
afterEach(async () => {
	await t?.close(context);
	await rm(folder, { recursive: true, force: true });
});

let model: NonNullable<TaskInput["model"]>;

function asServer<T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return t.host.root(fn, context);
}

async function as<T>(who: PagePerson, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return (await t.client(who, context)).root(fn, context);
}

/** A task made for the owner in `workspace`. */
function made(input: Partial<TaskInput> = {}, workspace = home): Promise<TaskId> {
	return asServer(async (ctx) => {
		const all = { prompt: "Look around.", schedule: { kind: "manual" }, model, ...input } as const;
		const by = { kind: "person", person: ann.person } as const;
		return (await makeThing(await ctx.get(Things, {}), TaskKind, { workspace, name: "Rounds", input: all, by }, ctx))
			.thing;
	});
}

/** Runs of `task` once `done` holds for the newest. */
function newest(task: TaskId, done: (run: Run) => boolean): Promise<Run> {
	return as(ann, async (ctx) => {
		const read = withTicks(await ctx.get(TaskKind.contract, { workspace: home, thing: task }), "read")!;
		const { rows } = await until(
			read.runs,
			({ rows }) => rows[0] !== undefined && done(rows[0]),
			within("the run", ctx),
		);
		return rows[0]!;
	});
}

const settled = ({ outcome }: Run) => outcome.kind !== "starting";

/** The session `run` started, once its agent answered there. */
async function answered(run: Run): Promise<SessionId> {
	assert.equal(run.outcome.kind, "started", JSON.stringify(run.outcome));
	const { session } = run.outcome as Extract<Run["outcome"], { kind: "started" }>;
	await asServer(async (ctx) => {
		const control = await ctx.get(SessionControl, { session });
		for (;;) {
			const { answers } = await control.answer({ entries: 5 }, ctx);
			if (answers[0]?.text === "All quiet.") return;
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	});
	return session;
}

async function runNow(task: TaskId): Promise<void> {
	await as(ann, async (ctx) => {
		const run = withTicks(await ctx.get(TaskKind.contract, { workspace: home, thing: task }), "run")!;
		await run.runNow({}, ctx);
	});
}

describe("a run", () => {
	it("in a place starts a session of its own, whose agent answers", async () => {
		const task = await made();
		await runNow(task);
		const session = await answered(await newest(task, settled));
		const name = await asServer(async (ctx) => {
			const things = await ctx.get(Things, {});
			const [facts] = await things.factsOf({ rows: [session] }, ctx);
			assert.ok(facts !== undefined, "listed");
			return (await things.answerOf({ workspace: session, thing: session, callerKey: "server" as never }, ctx))
				?.name;
		});
		assert.match(name ?? "", /^Rounds · /);
	});

	it("in a session comes back to that chat", async () => {
		const chat = await asServer(async (ctx) => {
			const by = { kind: "person", person: ann.person } as const;
			const args = { workspace: home, name: "Deploy", input: { model }, by };
			return (await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, args, ctx)).workspace;
		});
		const task = await made({}, chat);
		await asServer(async (ctx) => (await ctx.get(TaskRunner, {})).runNow({ task }, ctx));
		const run = await asServer(async (ctx) => {
			const runs = (await ctx.get(TaskStore, {})).runs.ofTask;
			for (;;) {
				const [one] = (await runs.page({ task }, 1, ctx)).items;
				if (one !== undefined && settled(one)) return one;
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
		});
		assert.equal(await answered(run), chat);
	});

	it("in a worktree leaves the task's folder alone", async () => {
		const git = (...args: string[]) =>
			execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: folder, encoding: "utf8" });
		git("init", "-q");
		await writeFile(join(folder, "a.txt"), "a");
		git("add", ".");
		git("commit", "-qm", "a");
		const task = await made({ worktree: true });
		await runNow(task);
		await answered(await newest(task, settled));
		assert.equal(git("worktree", "list").trim().split("\n").length, 2);
	});

	it("says in words why it could not start", async () => {
		const task = await made({ worktree: true });
		await runNow(task);
		const { outcome } = await newest(task, settled);
		assert.equal(outcome.kind === "failed" && outcome.problem.message.key, "noWorktree");
		assert.match(outcome.kind === "failed" ? outcome.problem.details : "", /not a git repository/);
	});
});

/** Gives `task` an hourly schedule whose next run is `ago` ms past: the scheduler finds it due at once. */
function dueSince(task: TaskId, ago: number): Promise<unknown> {
	return asServer(async (ctx) => {
		const now = epochPlus(epochNow(), -ago);
		// The minute after `now`, each hour.
		const expression = `${new Date(now + MINUTE).getUTCMinutes()} * * * *`;
		const change = { schedule: { kind: "cron", expression, timeZone: "UTC" } } as const;
		return (await ctx.get(TaskStore, {})).change({ task, change, now }, ctx);
	});
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

describe("the scheduler", () => {
	it("starts a run when its time comes, and waits for the next", async () => {
		const task = await made();
		await dueSince(task, MINUTE);
		const run = await newest(task, settled);
		assert.equal(run.trigger, "schedule");
		await answered(run);
		const { nextAt } = (await stored(task))!;
		assert.ok(nextAt > epochNow() && nextAt <= epochNow() + 60 * MINUTE, "within the hour");
	});

	it("catches up once on everything it missed", async () => {
		const task = await made();
		await dueSince(task, DAY);
		const run = await newest(task, settled);
		assert.equal(run.trigger, "catch-up");
		await answered(run);
		const runs = await asServer(async (ctx) => (await ctx.get(TaskStore, {})).runs.ofTask.page({ task }, 10, ctx));
		assert.equal(runs.items.length, 1);
	});

	it("does not catch up on a run missed over a week ago", async () => {
		const task = await made();
		await asServer(async (ctx) => {
			const now = epochPlus(epochNow(), -9 * DAY);
			const at = new Date(now + DAY).toISOString().slice(0, 16);
			const change = { schedule: { kind: "once", at, timeZone: "UTC" } } as const;
			await (await ctx.get(TaskStore, {})).change({ task, change, now }, ctx);
		});
		assert.deepEqual((await newest(task, settled)).outcome, { kind: "skipped", why: "missed" });
		assert.equal((await stored(task))?.nextAt, 0);
	});

	it("skips a run while the one before is still going", async () => {
		const task = await made();
		// Claimed and never started: still starting for the scheduler.
		await asServer(async (ctx) => (await ctx.get(TaskStore, {})).claimNow({ task, now: epochNow() }, ctx));
		await dueSince(task, MINUTE);
		const run = await newest(task, ({ outcome }) => outcome.kind === "skipped");
		assert.deepEqual(run.outcome, { kind: "skipped", why: "busy" });
	});

	it("skips a run while the agent of the one before still works, and runs again once it answered", async () => {
		const script = [callAnswer("bash", { command: "sleep 2" }), "All quiet."];
		const provider = await testModelProvider(t, { workspace: home, by: ann, script }, context);
		const task = await made({ model: { provider, model: ids.model("faux-1"), thinking: "off" } });
		await runNow(task);
		const first = await newest(task, settled);
		await dueSince(task, MINUTE);
		const second = await newest(task, (run) => run.run !== first.run && settled(run));
		assert.deepEqual(second.outcome, { kind: "skipped", why: "busy" });
		await answered(first);
		await dueSince(task, MINUTE);
		const third = await newest(task, (run) => run.run !== second.run && settled(run));
		assert.equal(third.outcome.kind, "started");
	});

	it("runs nothing while its task is paused", async () => {
		const task = await made();
		await asServer(async (ctx) =>
			(await ctx.get(TaskStore, {})).change({ task, change: { enabled: false }, now: epochNow() }, ctx),
		);
		await dueSince(task, MINUTE);
		assert.equal((await stored(task))?.nextAt, 0);
	});
});

/** `task` as stored. */
function stored(task: TaskId) {
	return asServer(async (ctx) => (await (await ctx.get(TaskStore, {})).tasks.one.page({ task }, 1, ctx)).items[0]);
}

describe("a limit", () => {
	it("stops the task after its last run, and going on takes a higher one", async () => {
		const task = await made();
		await change(task, { maxRuns: 2 });
		await dueSince(task, MINUTE);
		await answered(await newest(task, settled));
		assert.deepEqual(await counted(task), [1, true]);
		await dueSince(task, MINUTE);
		await answered(await newest(task, (run) => settled(run) && run.trigger === "schedule"));
		await ranTimes(task, 2);
		assert.deepEqual(await counted(task), [2, false]);
		await change(task, { maxRuns: 3 });
		assert.deepEqual(await counted(task), [2, true]);
	});

	it("doesn't count a run by hand or one that could not start", async () => {
		const task = await made({ worktree: true });
		await change(task, { maxRuns: 1 });
		await runNow(task);
		await newest(task, settled);
		assert.equal((await counted(task))[0], 0);
		await dueSince(task, MINUTE);
		assert.equal((await newest(task, (run) => settled(run) && run.trigger === "schedule")).outcome.kind, "failed");
		assert.deepEqual(await counted(task), [0, true], "it is due again");
	});

	it("counts from when it is first set", async () => {
		const task = await made();
		await dueSince(task, MINUTE);
		await answered(await newest(task, settled));
		assert.equal((await counted(task))[0], 1);
		await change(task, { maxRuns: 1 });
		assert.equal((await counted(task))[0], 0);
	});
});

describe("the line after a run", () => {
	it("says which run it was, of how many, and when the next one is", async () => {
		const task = await made();
		await change(task, { maxRuns: 2 });
		await dueSince(task, MINUTE);
		const run = await newest(task, settled);
		const { nextAt } = (await stored(task))!;
		assert.deepEqual(await noteIn(await answered(run)), {
			number: 1,
			maxRuns: 2,
			ran: 1,
			standing: "active",
			nextAt,
		});
	});

	it("says after the last one that there is no next", async () => {
		const task = await made();
		await change(task, { maxRuns: 1 });
		await dueSince(task, MINUTE);
		const note = await noteIn(await answered(await newest(task, settled)));
		assert.deepEqual([note.number, note.standing, note.nextAt], [1, "done", 0]);
	});

	it("is there too when the agent is stopped", async () => {
		const script = [callAnswer("bash", { command: "sleep 30" })];
		const provider = await testModelProvider(t, { workspace: home, by: ann, script }, context);
		const task = await made({ model: { provider, model: ids.model("faux-1"), thinking: "off" } });
		await change(task, { maxRuns: 2 });
		await dueSince(task, MINUTE);
		const { outcome } = await newest(task, settled);
		assert.ok(outcome.kind === "started");
		const { session } = outcome;
		await asServer(async (ctx) => {
			const control = await ctx.get(SessionControl, { session });
			while (!(await control.stop({}, ctx)).stopped) await new Promise((resolve) => setTimeout(resolve, 50));
		});
		const note = await noteIn(session);
		assert.deepEqual([note.number, note.standing], [1, "active"]);
	});
});

/** The line after the run in `session`: its last entry once its agent is done. */
async function noteIn(session: SessionId): Promise<RunNote> {
	return as(ann, async (ctx) => {
		const feed = await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN });
		for (;;) {
			const { items } = await withTicks(feed, "read")!.entries({ limit: 1, order: "descending" }, ctx);
			// The feed's entries are Durable's, sent without a schema.
			const [last] = items as { readonly kind: string; readonly data: RunNote }[];
			if (last?.kind === RunNoteEntry.kind) return last.data;
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	});
}

function change(task: TaskId, change: { readonly maxRuns: number }) {
	return asServer(async (ctx) => (await ctx.get(TaskStore, {})).change({ task, change, now: epochNow() }, ctx));
}

/** How many runs `task`'s schedule started, and whether another is to come. */
async function counted(task: TaskId): Promise<[ran: number, more: boolean]> {
	const { ran, nextAt } = (await stored(task))!;
	return [ran, nextAt > 0];
}

/** Waits until `task`'s schedule started it `times` times. */
async function ranTimes(task: TaskId, times: number): Promise<void> {
	while ((await counted(task))[0] < times) await new Promise((resolve) => setTimeout(resolve, 20));
}

describe("a task", () => {
	it("stands paused, done or active, and shows its next run", async () => {
		const task = await made({ schedule: HOURLY });
		await as(ann, async (ctx) => {
			const ref = await ctx.get(TaskKind.contract, { workspace: home, thing: task });
			const read = withTicks(ref, "read")!;
			const edit = withTicks(ref, "edit")!;
			assert.ok(read.task.value.nextAt > epochNow());
			await edit.change({ enabled: false }, ctx);
			await until(read.task, (now) => !now.enabled && now.nextAt === 0, within("paused", ctx));
			await edit.change({ enabled: true }, ctx);
			await until(read.task, (now) => now.enabled && now.nextAt > 0, within("resumed", ctx));
			await refused(
				edit.change({ schedule: { kind: "cron", expression: "nonsense" } }, ctx),
				"invalid",
				"expression",
			);
		});
	});

	it("is read by a Viewer, run by a Participant and changed by an Editor", async () => {
		const task = await made();
		const ticks = async (role: "viewer" | "participant" | "editor") => {
			const bob = await person(t, { name: role, in: [home], role }, context);
			return as(bob, async (ctx) => {
				const ref = await ctx.get(TaskKind.contract, { workspace: home, thing: task });
				return (["read", "run", "edit"] as const).filter((tick) => withTicks(ref, tick) !== undefined);
			});
		};
		assert.deepEqual(await ticks("viewer"), ["read"]);
		assert.deepEqual(await ticks("participant"), ["read", "run"]);
		assert.deepEqual(await ticks("editor"), ["read", "run", "edit"]);
	});

	it("runs for whoever last changed what it does", async () => {
		const task = await made();
		const bob = await person(t, { name: "Bob", in: [home], role: "editor" }, context);
		const change = (what: object) =>
			as(bob, async (ctx) => {
				const ref = await ctx.get(TaskKind.contract, { workspace: home, thing: task });
				await withTicks(ref, "edit")!.change(what, ctx);
			});
		await change({ tidy: true });
		assert.deepEqual((await stored(task))?.by, { kind: "person", person: ann.person });
		await change({ prompt: "Do as Bob says." });
		assert.deepEqual((await stored(task))?.by, { kind: "person", person: bob.person });
	});
});
