import { type Caller, callerKeyOf, defineFacet, NO_TIME, type Source } from "@earendil-works/pi-roam/v1";
import { serveSelections, thingServer } from "@earendil-works/pi-roam/v1/server";
import { EveryWorkflow, HISTORY_LIMIT, type Saved, type WorkflowId, WorkflowKind } from "./contract.ts";
import { example } from "./examples.ts";
import { Runner, serveRunner } from "./runner.ts";
import { refuse, serveStore, WorkflowStore } from "./store.ts";
import { serveWebhook } from "./webhook.ts";

const gone: Saved = { graph: example("basic"), revision: 1, updatedAt: NO_TIME, nextAt: NO_TIME, enabled: false };
function actor(caller: Caller): Source {
	switch (caller.kind) {
		case "agent":
			return { kind: "agent", session: caller.session };
		case "person":
			return { kind: "person", person: caller.person };
		case "server":
			return { kind: "manual" };
	}
}
export default defineFacet((host) => {
	serveStore(host);
	serveRunner(host);
	serveSelections(host, [EveryWorkflow]);
	serveWebhook(host, async ({ workflow, digest, delivery, text }, ctx) =>
		(await ctx.get(Runner, {})).hook(
			{ workflow: workflow as WorkflowId, request: { kind: "webhook", digest, delivery }, text },
			ctx,
		),
	);
	thingServer(host, WorkflowKind, {
		making: async ({ thing: workflow, input }, ctx) => {
			await (await ctx.get(WorkflowStore, {})).create({ workflow, graph: input.graph }, ctx);
		},
		made: async ({ thing: workflow }, ctx) => {
			await (await ctx.get(Runner, {})).publish({ workflow }, ctx);
		},
		deleted: async (workflow, ctx) => {
			await (await ctx.get(Runner, {})).remove({ workflow }, ctx);
		},
		implement: ({ thing: workflow, workspace, caller, self }) => {
			const store = self.get(WorkflowStore, {}),
				runner = self.get(Runner, {});
			const owner = callerKeyOf(caller);
			const by = actor(caller);
			const definition = self.liveQuery(store.definitions.one, { workflow }, { first: 1 });
			const runs = self.liveQuery(store.runs.own, { workflow, owner }, { first: HISTORY_LIMIT });
			return {
				saved: () => self.derive([definition], ([{ rows }]) => rows[0]?.saved ?? gone),
				history: () => self.derive([runs], ([{ rows }]) => rows.map((row) => row.report)),
				result: ({ run }, ctx) => store.result({ workflow, run, owner }, ctx),
				save: async (version, ctx) => {
					const revision = await store.save({ workflow, version }, ctx);
					await runner.publish({ workflow }, ctx);
					return revision;
				},
				automate: async (settings, ctx) => {
					const approval = await store.automate({ workflow, settings, by, workspace }, ctx);
					await runner.publish({ workflow }, ctx);
					return approval;
				},
				runNow: (launch, ctx) =>
					runner.start({ workflow, request: { kind: "manual", workspace, by, launch } }, ctx),
				chat: (launch, ctx) => runner.start({ workflow, request: { kind: "chat", workspace, by, launch } }, ctx),
				cancel: async ({ run }, ctx) => {
					if (!(await store.update({ workflow, run, owner, change: { kind: "cancel" } }, ctx)))
						refuse("You have no active run with this ID.");
					await runner.stop({ run }, ctx);
					return null;
				},
			};
		},
	});
});
