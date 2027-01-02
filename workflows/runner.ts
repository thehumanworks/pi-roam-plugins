// The server owns the attempt after admission. Closing a page cannot cancel a run;
// an explicit stop, deletion, permission loss or server shutdown can.
import {
	CallerKey,
	type Context,
	type Ctx,
	callerKeyOf,
	contribute,
	type EpochMs,
	epochNow,
	type FacetHost,
	isChordError,
	method,
	NO_TIME,
	obj,
	oneOf,
	type PiRoamPrincipal,
	reportError,
	type SessionId,
	Source,
	sleep,
	str,
	until,
	WorkspaceId,
	withAbortSignal,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { callerOf, Gives, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { approvedSessionValid, automationSession, createAgentRunner } from "./agent.server.ts";
import { Activated, type Binding, MAX_TEXT, Started, Switch, WorkflowId } from "./contract.ts";
import { execute } from "./execute.ts";
import { WorkflowFacts } from "./facts.ts";
import { automationIssue, plan } from "./graph.ts";
import { workflowsPlugin } from "./plugin.ts";
import { type Claim, Hook, Manual, type Request, refuse, WorkflowStore } from "./store.ts";

const Key = obj({ workflow: WorkflowId });
export const Runner = workflowsPlugin.local("runner", {
	version: 1,
	params: {},
	members: {
		start: method(obj({ workflow: WorkflowId, request: Manual }), Started),
		hook: method(
			obj({ workflow: WorkflowId, request: Hook, text: str({ max: MAX_TEXT }) }),
			oneOf("missing", "busy", "accepted", "duplicate", "invalid"),
		),
		automate: method(obj({ workflow: WorkflowId, settings: Switch, by: Source, workspace: WorkspaceId }), Activated),
		publish: method(Key),
		stop: method(obj({ workflow: WorkflowId, run: str(), owner: CallerKey })),
		remove: method(Key),
	},
});
const LIMIT_MS = 5 * 60_000;
const TICK = 30000;
const MAX_ACTIVE = 8;

type Root = Ctx<PiRoamPrincipal>;

type Principal = Pick<Claim, "workflow" | "workspace" | "by" | "session">;

/** When a workflow moves or an actor loses access, a new approval is required. */
async function permitted({ workflow, workspace, by, session }: Principal, ctx: Root) {
	if (by.kind !== "person") return false;
	const access = await ctx.get(Gives, { workspace, callerKey: callerKeyOf(callerOf(by)) });
	try {
		const answer = access.answers.value[workflow];
		return (
			answer?.depth === 0 &&
			answer.ticks.includes("manage") &&
			(!session || (await approvedSessionValid(workspace, session, by, ctx)))
		);
	} finally {
		access.release();
	}
}

/** Watch access through the in-flight request. A session's separate Send check lives in agent.server. */
async function follow(claim: Claim, revoked: AbortController, ctx: Root) {
	const { workflow, workspace, by, report } = claim;
	if (by.kind !== "agent" && by.kind !== "person") throw new Error("Run as a person or session agent.");
	const access = await ctx.get(Gives, { workspace, callerKey: callerKeyOf(callerOf(by)) });
	const auto = report.source === "schedule" || report.source === "webhook";
	const { context, cancel } = withCancel(ctx);
	const lost = (answers: typeof access.answers.value) => {
		const answer = answers[workflow];
		// A manual/tool run may use the Run tick Pi grants through a child session.
		// Only an unattended approval is tied to the workflow's physical home.
		return !answer || (auto && answer.depth !== 0) || !answer.ticks.includes(auto ? "manage" : "run");
	};
	const abort = () => {
		if (!context.abortSignal?.aborted) revoked.abort();
	};
	if (lost(access.answers.value)) abort();
	else void until(access.answers, lost, context).then(abort, abort);
	return () => {
		cancel();
		access.release();
	};
}

export function serveRunner(host: FacetHost<PiRoamPrincipal>) {
	host.serve(Runner, (_params, self) => {
		const store = self.get(WorkflowStore, {}),
			facts = self.get(WorkflowFacts, {});
		const runtime = self.registry(ServerRuntime);
		const live = Promise.withResolvers<Root>();
		const activating = new Set<WorkflowId>();
		const active = new Map<string, { workflow: WorkflowId; abort: AbortController }>();
		let claiming = 0;
		const capacity = () => MAX_ACTIVE - active.size - claiming;
		let wake = () => {};
		self.on(store.earliest, () => wake());

		const publish = ({ workflow }: { workflow: WorkflowId }, ctx: Context) => facts.publish({ workflow }, ctx);

		const dispatch = (claim: Claim, event: string, bindings: Binding[], ctx: Root) => {
			const {
				workflow,
				report: { run },
				workspace,
				by,
				graph,
			} = claim;
			const abort = new AbortController();
			const revoked = new AbortController();
			const signal = AbortSignal.any([abort.signal, revoked.signal, AbortSignal.timeout(LIMIT_MS)]);
			active.set(run, { workflow, abort });
			const start = async () => {
				try {
					await runtime.value.host.root(
						async (root) => {
							const stop = await follow(claim, revoked, root);
							try {
								const ask = createAgentRunner(workspace, by, run, root, claim.session);
								await execute({
									graph,
									steps: plan(graph),
									bindings,
									event,
									ask,
									link: async (step, session) => {
										// Its own small write: it neither holds up the run nor ends with it.
										await store.link({ workflow, session: { run, step, ...session } }, ctx);
									},
									update: async (change) => {
										root.abortSignal?.throwIfAborted();
										return store.update({ workflow, run, change }, root);
									},
								});
							} finally {
								stop();
							}
						},
						withAbortSignal(signal, ctx),
					);
				} catch (error) {
					if (ctx.abortSignal?.aborted) return;
					const message = revoked.signal.aborted
						? "Run permission was withdrawn."
						: signal.aborted
							? "The run stopped or exceeded five minutes."
							: error instanceof Error && !isChordError(error)
								? error.message.slice(0, 500)
								: "This run could not finish.";
					await store.update({ workflow, run, change: { kind: "fail", message } }, ctx);
				} finally {
					active.delete(run);
					wake();
				}
			};
			void start().catch((error) => {
				if (!ctx.abortSignal?.aborted) reportError("workflows: could not settle a run", error, ctx);
			});
		};

		// Reserve synchronously across all sources. Once accepted for admission, the run outlives
		// its HTTP request / page, including the gap between committing the receipt and dispatch.
		const launch = async (
			workflow: WorkflowId,
			request: Request,
			event: string,
			caller: Context,
			now: EpochMs = epochNow(),
		) => {
			const ctx = await live.promise;
			caller.abortSignal?.throwIfAborted();
			if (capacity() <= 0) {
				// Retry receipts cost no slot. This transaction must never start new work.
				if (request.kind === "webhook" || ("launch" in request && request.launch.requestId)) {
					return store.begin({ workflow, request, now, lookupOnly: true }, ctx);
				}
				return { kind: "busy" } as const;
			}
			claiming++;
			try {
				const answer = await store.begin({ workflow, request, now }, ctx);
				if (answer.kind === "accepted")
					dispatch(answer.claim, event, ("launch" in request ? request.launch.inputs : undefined) ?? [], ctx);
				return answer;
			} finally {
				claiming--;
				wake();
			}
		};

		const due = async (ctx: Root) => {
			const now = epochNow(),
				limit = capacity();
			if (limit <= 0 || !store.earliest.value || store.earliest.value > now) return;
			const page = await store.definitions.due.page({ now }, limit, ctx);
			for (const { workflow, saved } of page.items) {
				const slot = { workflow, nextAt: saved.nextAt };
				const owner = await store.scheduleOwner(slot, ctx);
				if (!owner) continue;
				if (!(await runtime.value.host.root((root) => permitted({ workflow, ...owner }, root), ctx))) {
					await store.suspend(slot, ctx);
					await publish({ workflow }, ctx);
					continue;
				}
				await launch(workflow, { kind: "schedule" }, new Date(now).toISOString(), ctx, now);
			}
		};
		self.onLive(async (ctx) => {
			await store.interrupt({}, ctx);
			live.resolve(ctx);
			// The retry boundary is below recovery. A timer error never interrupts live manual runs.
			while (!ctx.abortSignal?.aborted) {
				try {
					await due(ctx);
					const waiter = Promise.withResolvers<void>();
					wake = () => waiter.resolve();
					const next = store.earliest.value;
					const wait =
						next === NO_TIME || capacity() <= 0 ? TICK : Math.min(TICK, Math.max(50, next - epochNow()));
					const { context, cancel } = withCancel(ctx);
					try {
						await Promise.race([waiter.promise, sleep(wait, context)]);
					} finally {
						cancel();
					}
				} catch (error) {
					if (ctx.abortSignal?.aborted) return;
					reportError("workflows: schedule check failed", error, ctx);
					await sleep(1000, ctx);
				}
			}
		});

		return {
			publish,
			automate: async ({ workflow, settings, workspace, by }, caller) => {
				if (by.kind !== "person") return refuse("Only people may enable automatic runs.");
				if (activating.has(workflow)) return refuse("Another person is updating automatic runs. Try again.");
				activating.add(workflow);
				try {
					const [row] = (await store.definitions.one.page({ workflow }, 1, caller)).items;
					if (!row || row.saved.revision !== settings.revision)
						return refuse("The saved revision changed. Reload and review before approving.");
					if (
						settings.enabled &&
						!(await runtime.value.host.root((root) => permitted({ workflow, workspace, by }, root), caller))
					)
						return refuse("Open the workflow in its own workspace as an admin to enable automatic runs.");
					const issue = settings.enabled && automationIssue(row.saved.graph);
					if (issue) return refuse(issue);
					let session: SessionId | undefined;
					if (settings.enabled && row.saved.graph.nodes.some((n) => n.kind === "agent")) {
						const previous = await store.approval({ workflow }, caller);
						session = await runtime.value.host.root(async (root) => {
							if (
								previous?.session &&
								previous.workspace === workspace &&
								previous.by.kind === "person" &&
								previous.by.person === by.person &&
								(await approvedSessionValid(workspace, previous.session, by, root))
							)
								return previous.session;
							return automationSession(workspace, by, workflow, root).catch(() =>
								refuse(
									"Automatic agent runs need permission to create a private session here or Send in this session.",
								),
							);
						}, caller);
					}
					const result = await store.automate(
						{ workflow, settings, workspace, by, ...(session ? { session } : {}) },
						caller,
					);
					await publish({ workflow }, caller);
					return result;
				} finally {
					activating.delete(workflow);
				}
			},
			start: async ({ workflow, request }, ctx) => {
				const answer = await launch(workflow, request, request.launch.event ?? "", ctx);
				switch (answer.kind) {
					case "busy":
						return refuse("Workflows are busy. Try again shortly.");
					case "missing":
						return refuse("This workflow is no longer available.");
					case "duplicate":
						return { run: answer.run };
					case "accepted":
						return { run: answer.claim.report.run };
				}
			},
			hook: async ({ workflow, request, text }, ctx) => {
				const key = { workflow, digest: request.digest };
				const owner = await store.hookOwner(key, ctx);
				if (!owner) return "missing" as const;
				// A failed lookup also rejects delivery, but only confirmed loss of Manage revokes approval.
				const allowed = await runtime.value.host
					.root((r) => permitted({ workflow, ...owner }, r), ctx)
					.catch(() => null);
				if (!allowed) {
					if (allowed === false && (await store.suspendHook(key, ctx))) await publish({ workflow }, ctx);
					return "missing" as const;
				}
				return (await launch(workflow, request, text, ctx)).kind;
			},
			stop: async ({ workflow, run, owner }, caller) => {
				const ctx = await live.promise;
				caller.abortSignal?.throwIfAborted();
				// Once the server accepts Stop, a dropped caller cannot strand a paid request.
				if (!(await store.update({ workflow, run, owner, change: { kind: "cancel" } }, ctx)))
					refuse("You have no active run with this ID.");
				active.get(run)?.abort.abort();
				return null;
			},
			remove: async ({ workflow }, ctx) => {
				await store.forget({ workflow }, ctx);
				for (const task of active.values()) if (task.workflow === workflow) task.abort.abort();
				return null;
			},
		};
	});
	// Keep the scheduler alive even if every page is closed.
	contribute(host, workflowsPlugin.id("clock"), (self) => {
		self.get(Runner, {});
	});
}
