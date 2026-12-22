// A store written by version 0.1.0, before tasks had a limit, opened by this version: every task and run is still there,
// without a limit, and is counted from now on.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	epochOf,
	type Facet,
	type Host,
	method,
	NO_TIME,
	openStore,
	type PiRoamPrincipal,
	Server,
	sqliteBackend,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type RunId, TaskKind } from "../contract.ts";
import { scheduledPlugin } from "../plugin.ts";
import { RunsV1, serveStore, TaskStore, TasksV1 } from "../store.ts";

const task = ids.thing("t1", TaskKind);
const run = uuidv7() as RunId;
const HOUR = 3_600_000;
const NOON = epochOf(Date.parse("2026-12-22T12:00Z"));

/** Version 0.1.0's store, by the same name, so its tables are the same ones. */
const OldStore = scheduledPlugin.local("store", { version: 1, params: {}, members: { fill: method() } });

const old = defineFacet((host) => {
	host.serve(OldStore, (_params, self) => {
		const tasks = self.table(TasksV1);
		const runs = self.table(RunsV1);
		return {
			fill: (ctx) =>
				self.tx(async (tx) => {
					tx.put(tasks, {
						task,
						prompt: "Look around.",
						schedule: { kind: "cron", expression: "0 * * * *", timeZone: "UTC" },
						model: null,
						location: null,
						worktree: false,
						tidy: false,
						enabled: true,
						nextAt: NOON,
						by: { kind: "manual" },
						madeAt: epochOf(NOON - HOUR),
					});
					const outcome = { kind: "skipped", why: "busy" } as const;
					const at = epochOf(NOON - HOUR);
					tx.put(runs, { run, task, dueAt: at, startedAt: at, trigger: "schedule", outcome, starting: false });
					return null;
				}, ctx),
		};
	});
});

it("keeps every task and run, and counts from now on", async () => {
	const folder = await mkdtemp(join(tmpdir(), "scheduled-store-"));
	const path = join(folder, "store.db");
	try {
		await on(path, old, async (host) => void (await (await host.get(OldStore, {}, context)).fill(context)));
		await on(path, defineFacet(serveStore), async (host) => {
			const store = await host.get(TaskStore, {}, context);
			const read = async () => (await store.tasks.one.page({ task }, 1, context)).items[0]!;
			const { prompt, nextAt, maxRuns, ran } = await read();
			assert.deepEqual(
				{ prompt, nextAt, maxRuns, ran },
				{ prompt: "Look around.", nextAt: NOON, maxRuns: 0, ran: 0 },
			);
			assert.equal((await store.runs.ofTask.page({ task }, 10, context)).items[0]?.run, run);

			await store.change({ task, change: { maxRuns: 1 }, now: epochOf(NOON - 1) }, context);
			const [claim] = await store.claimDue({ now: NOON }, context);
			assert.equal(claim?.number, 1);
			assert.equal((await read()).nextAt, NO_TIME);
		});
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
});

/** Runs `work` on a host whose store is the file at `path`, with `facet` loaded; closed after it. */
async function on(path: string, facet: Facet<PiRoamPrincipal>, work: (host: Host<PiRoamPrincipal>) => Promise<void>) {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
	const host = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		store,
		onError: (error) => assert.fail(error.kind),
	});
	try {
		await host.load([{ name: "scheduled", facet }], context);
		await work(host);
	} finally {
		await host.close(context);
		await store.close(context);
	}
}
