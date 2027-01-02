// A saved definition and the summary shown in lists live in different stores. Repair missed
// publications once at startup and serialize each workflow's writes with that pass.
import {
	type Context,
	type FacetHost,
	method,
	obj,
	type PiRoamPrincipal,
	type Reference,
	reportError,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { setRowFacts, Things } from "@earendil-works/pi-roam/v1/server";
import { type Saved, WorkflowId, WorkflowKind, type WorkflowSummary } from "./contract.ts";
import { runIssue, trigger } from "./graph.ts";
import { workflowsPlugin } from "./plugin.ts";
import { WorkflowStore } from "./store.ts";

export const WorkflowFacts = workflowsPlugin.local("facts", {
	version: 1,
	params: {},
	members: { publish: method(obj({ workflow: WorkflowId })) },
});

type Summary = Static<typeof WorkflowSummary.schema>;
type World = Awaited<ReturnType<Reference<typeof Things>["factsOf"]>>[number];

function summaryOf({ graph, updatedAt, enabled }: Saved): Summary {
	return {
		mode: trigger(graph)?.mode ?? "manual",
		steps: graph.nodes.length,
		ready: !runIssue(graph),
		updatedAt,
		enabled,
	};
}

function current(world: World | undefined, expected: Summary): boolean {
	const summary = world?.summary as Summary | null | undefined;
	return (
		world?.attention === "none" &&
		world.touchedAt === expected.updatedAt &&
		summary?.updatedAt === expected.updatedAt &&
		summary.mode === expected.mode &&
		summary.steps === expected.steps &&
		summary.ready === expected.ready &&
		summary.enabled === expected.enabled
	);
}

export function serveFacts(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(WorkflowFacts, (_params, self) => {
		const store = self.get(WorkflowStore, {});
		const things = self.get(Things, {});
		const turns = new Map<WorkflowId, Promise<void>>();
		const publishNow = async (workflow: WorkflowId, ctx: Context) => {
			// Always re-read at our turn. A save may have overtaken the startup page.
			const [row] = (await store.definitions.one.page({ workflow }, 1, ctx)).items;
			if (!row) return;
			const [world] = await things.factsOf({ rows: [workflow] }, ctx);
			const summary = summaryOf(row.saved);
			if (current(world, summary)) return;
			// factsOf only sees live rows. An archived workflow still has a kind and accepts
			// facts, so a suspension while archived will already be visible on restore.
			if (!world && (await things.kindOf({ thing: workflow }, ctx)) !== WorkflowKind.name) return;
			await setRowFacts(
				things,
				WorkflowKind,
				{ row: workflow, touchedAt: summary.updatedAt, attention: "none", summary },
				ctx,
			);
		};
		const publish = async ({ workflow }: { workflow: WorkflowId }, ctx: Context) => {
			const turn = (turns.get(workflow) ?? Promise.resolve()).then(async () => {
				try {
					await publishNow(workflow, ctx);
				} catch (error) {
					// A cancelled or failed write must not suppress the next publisher in line.
					if (!ctx.abortSignal?.aborted) reportError("workflows: could not publish summary", error, ctx);
				}
			});
			turns.set(workflow, turn);
			await turn;
			if (turns.get(workflow) === turn) turns.delete(workflow);
			return null;
		};
		self.onLive(async (ctx) => {
			let after: string | undefined;
			do {
				const page = await store.definitions.all.page({}, 64, ctx, { after });
				if (!page.items.length) break;
				const rows = page.items.map(({ workflow }) => workflow);
				const world = new Map((await things.factsOf({ rows }, ctx)).map((row) => [row.row, row]));
				for (const { workflow, saved } of page.items) {
					if (!current(world.get(workflow), summaryOf(saved))) await publish({ workflow }, ctx);
				}
				after = page.next;
			} while (after !== undefined);
		});
		return { publish };
	});
}
