// Server only. A claim captures a saved graph and its actor in the same commit as the run ID.
// No payloads (including webhook bodies and attachments) are part of the workflow definition.
import {
	and,
	bool,
	CallerKey,
	callerKeyOf,
	EpochMs,
	epochNow,
	epochPlus,
	eq,
	type FacetHost,
	gt,
	int,
	invalid,
	json,
	lit,
	lt,
	lte,
	method,
	NO_TIME,
	nullable,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	queries,
	query,
	SessionId,
	Source,
	type Static,
	str,
	type Tx,
	union,
	uuidv7,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { callerOf } from "@earendil-works/pi-roam/v1/server";
import {
	Activated,
	Graph,
	Launch,
	Revision,
	Run,
	RunId,
	Save,
	Saved,
	StepSession,
	Switch,
	WorkflowId,
} from "./contract.ts";
import { prepare } from "./execute.ts";
import { automationIssue, plan, structuralIssue, trigger } from "./graph.ts";
import { messages } from "./messages.ts";
import { workflowsPlugin } from "./plugin.ts";
import { Change, pending, transition } from "./run.ts";
import { matches, newToken } from "./webhook.ts";

export const Manual = obj({ kind: oneOf("manual", "chat"), by: Source, workspace: WorkspaceId, launch: Launch });
export const Hook = obj({ kind: lit("webhook"), digest: str(), delivery: str() });
const Due = obj({ kind: lit("schedule") });
const Request = union([Manual, Hook, Due]);
export type Request = Static<typeof Request>;
const Slot = obj({ workflow: WorkflowId, nextAt: EpochMs });
const Actor = nullable(obj({ by: Source, workspace: WorkspaceId, session: opt(SessionId) }));
export const Claim = obj({
	workflow: WorkflowId,
	workspace: WorkspaceId,
	by: Source,
	session: opt(SessionId),
	graph: Graph,
	report: Run,
});
export type Claim = Static<typeof Claim>;
const Receipt = union([
	obj({ kind: lit("accepted"), claim: Claim }),
	obj({ kind: lit("duplicate"), run: RunId }),
	obj({ kind: oneOf("missing", "busy") }),
]);
type Receipt = Static<typeof Receipt>;
const Public = obj({ workflow: WorkflowId, saved: Saved });
const Key = obj({ workflow: WorkflowId });
const StoredRun = obj({ run: RunId, report: Run });
const StoredApproval = nullable(
	obj({ by: Source, workspace: WorkspaceId, session: opt(SessionId), digest: str(), generation: opt(str()) }),
);
// Only agent automations have an execution session. Their old approval covered prompts, not tools.
export function migrateApproval(old: unknown): Static<typeof StoredApproval> {
	if (typeof old !== "object" || old === null || "session" in old) return null;
	// Chord validates the migrated cell against StoredApproval before returning it.
	return old as Static<typeof StoredApproval>;
}
const HookKey = obj({ workflow: WorkflowId, digest: str() });

const Owned = obj({ workflow: WorkflowId, owner: CallerKey });
export const WorkflowStore = workflowsPlugin.local("store", {
	version: 2,
	params: {},
	members: {
		definitions: queries(Public, { one: Key, all: obj({}), due: obj({ now: EpochMs }) }),
		runs: queries(StoredRun, { own: Owned }),
		sessions: queries(StepSession, { own: Owned }),
		earliest: EpochMs,
		create: method(obj({ workflow: WorkflowId, graph: Graph })),
		save: method(obj({ workflow: WorkflowId, version: Save }), Revision),
		automate: method(
			obj({ workflow: WorkflowId, settings: Switch, by: Source, workspace: WorkspaceId, session: opt(SessionId) }),
			Activated,
		),
		approval: method(Key, Actor),
		hookOwner: method(HookKey, Actor),
		suspendHook: method(HookKey, bool()),
		begin: method(obj({ workflow: WorkflowId, request: Request, now: EpochMs, lookupOnly: opt(bool()) }), Receipt),
		update: method(obj({ workflow: WorkflowId, run: RunId, change: Change, owner: opt(CallerKey) }), bool()),
		link: method(obj({ workflow: WorkflowId, session: StepSession }), bool()),
		interrupt: method(obj({})),
		scheduleOwner: method(Slot, Actor),
		suspend: method(Slot),
		result: method(obj({ workflow: WorkflowId, run: RunId, owner: CallerKey }), nullable(Run)),
		forget: method(Key),
	},
});

const Definitions = workflowsPlugin.table("definitions", {
	version: 1,
	columns: {
		workflow: WorkflowId,
		revision: int(),
		graph: json(Graph, { version: 1 }),
		updatedAt: EpochMs,
		approval: json(StoredApproval, { version: 2, migrate: migrateApproval }),
		nextAt: EpochMs,
	},
	key: ["workflow"],
	indexes: { due: ["nextAt", "workflow"] },
});
const Runs = workflowsPlugin.table("runs", {
	version: 1,
	columns: {
		workflow: WorkflowId,
		owner: CallerKey,
		run: str(),
		request: str(),
		active: bool(),
		report: json(Run, { version: 1 }),
	},
	key: ["run"],
	indexes: { by_owner: ["workflow", "owner", "run"], by_flow: ["workflow", "run"], by_active: ["active", "run"] },
});
// Only the address of a step's transcript. Durable, in the session's worker, holds the transcript itself.
// Its own table: run reports keep the format earlier releases can read.
const Sessions = workflowsPlugin.table("step-sessions", {
	version: 1,
	columns: {
		workflow: WorkflowId,
		owner: CallerKey,
		run: str(),
		step: str(),
		session: SessionId,
		conversation: str<ConversationKey>(),
	},
	key: ["run", "step"],
	indexes: { by_owner: ["workflow", "owner", "run", "step"] },
});
const KEEP = 48;

export function refuse(reason: string): never {
	throw invalid("args", `workflows: ${reason}`, { message: messages.message("invalid", reason) });
}
function validate(graph: Graph) {
	const issue = structuralIssue(graph);
	if (issue) refuse(issue);
}
function checkRevision(actual: number, expected: number) {
	if (actual !== expected)
		throw invalid("args", "workflows: revision conflict. Read the current graph before saving or running.", {
			message: messages.message("conflict"),
		});
}
/** Intervals keep their original phase across sleep. At most one catch-up, none queued behind a busy run. */
export function following(due: EpochMs, now: EpochMs, minutes: number): EpochMs {
	const period = minutes * 60_000;
	return epochPlus(due, period * (Math.floor((now - due) / period) + 1));
}
export function serveStore(host: FacetHost<PiRoamPrincipal>) {
	host.serve(WorkflowStore, (_params, self) => {
		const definitions = self.table(Definitions),
			runs = self.table(Runs),
			sessions = self.table(Sessions);
		const first = self.query(
			definitions,
			query(Definitions)
				.where((c) => gt(c.nextAt, NO_TIME))
				.orderBy((c) => c.nextAt, "asc"),
			1,
		);
		const get = async (tx: Tx, workflow: WorkflowId) => {
			const row = await tx.get(definitions, { workflow });
			if (!row) throw invalid("args", "workflows: missing workflow", { message: messages.message("missing") });
			return row;
		};
		return {
			definitions: self.queries(
				definitions,
				{
					map: ({ workflow, revision, graph, updatedAt, approval, nextAt }) => ({
						workflow,
						saved: {
							revision,
							graph,
							updatedAt,
							enabled: approval !== null,
							nextAt,
							...(approval?.generation ? { generation: approval.generation } : {}),
						},
					}),
				},
				{
					all: (_args: Record<never, never>) => query(Definitions).orderBy((c) => c.workflow),
					one: ({ workflow }: { workflow: WorkflowId }) =>
						query(Definitions).where((c) => eq(c.workflow, workflow)),
					due: ({ now }: { now: EpochMs }) =>
						query(Definitions)
							.where((c) => and(gt(c.nextAt, NO_TIME), lte(c.nextAt, now)))
							.orderBy((c) => c.nextAt, "asc"),
				},
			),
			runs: self.queries(
				runs,
				{ map: ({ run, report }) => ({ run, report }) },
				{
					own: ({ workflow, owner }: { workflow: WorkflowId; owner: CallerKey }) =>
						query(Runs)
							.where((c) => and(eq(c.workflow, workflow), eq(c.owner, owner)))
							.orderBy((c) => c.run, "desc"),
				},
			),
			sessions: self.queries(
				sessions,
				{ map: ({ run, step, session, conversation }) => ({ run, step, session, conversation }) },
				{
					own: ({ workflow, owner }: { workflow: WorkflowId; owner: CallerKey }) =>
						query(Sessions)
							.where((c) => and(eq(c.workflow, workflow), eq(c.owner, owner)))
							.orderBy((c) => c.run, "desc"),
				},
			),
			earliest: self.derive([first], ([[row]]) => row?.nextAt ?? NO_TIME),
			create: ({ workflow, graph }, ctx) =>
				self.tx(async (tx) => {
					validate(graph);
					tx.put(definitions, {
						workflow,
						graph,
						revision: 1,
						updatedAt: epochNow(),
						approval: null,
						nextAt: NO_TIME,
					});
					return null;
				}, ctx),
			save: ({ workflow, version }, ctx) =>
				self.tx(async (tx) => {
					const row = await get(tx, workflow);
					checkRevision(row.revision, version.revision);
					validate(version.graph);
					const revision = row.revision + 1;
					// Even a trusted editor cannot inherit another person's approval for new code.
					tx.update(
						definitions,
						{ workflow },
						{ graph: version.graph, revision, updatedAt: epochNow(), approval: null, nextAt: NO_TIME },
					);
					return revision;
				}, ctx),
			approval: ({ workflow }, ctx) =>
				self.tx(async (tx) => {
					const approval = (await get(tx, workflow)).approval;
					if (!approval) return null;
					const { by, workspace, session } = approval;
					return { by, workspace, ...(session ? { session } : {}) };
				}, ctx),
			automate: ({ workflow, settings, by, workspace, session }, ctx) =>
				self.tx(async (tx) => {
					const row = await get(tx, workflow);
					checkRevision(row.revision, settings.revision);
					if (by.kind !== "person") refuse("Only people may enable automatic runs.");
					const start = trigger(row.graph);
					if (settings.enabled) {
						const issue = automationIssue(row.graph);
						if (issue) refuse(issue);
						if (row.graph.nodes.some((n) => n.kind === "agent") && !session)
							refuse("Approve an execution session for automatic agent runs.");
					}
					const issued = settings.enabled && start?.mode === "webhook" ? newToken() : null;
					const activation = issued ? { generation: uuidv7() } : {};
					const now = epochNow();
					const nextAt =
						settings.enabled && start?.mode === "schedule"
							? epochPlus(now, (start.everyMinutes ?? 1) * 60000)
							: NO_TIME;
					tx.update(
						definitions,
						{ workflow },
						{
							approval: settings.enabled
								? {
										by,
										workspace,
										...(session ? { session } : {}),
										digest: issued?.digest ?? "",
										...activation,
									}
								: null,
							nextAt,
							updatedAt: now,
						},
					);
					return { token: issued?.token ?? null, ...activation };
				}, ctx),
			result: ({ workflow, run, owner }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(runs, { run });
					return row?.workflow === workflow && row.owner === owner ? row.report : null;
				}, ctx),
			scheduleOwner: ({ workflow, nextAt }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(definitions, { workflow });
					if (!row || row.nextAt !== nextAt || nextAt === NO_TIME) return null;
					if (!row.approval) {
						// A migrated schedule still has its old indexed deadline. Retire it on first wake.
						tx.update(definitions, { workflow }, { nextAt: NO_TIME });
						return null;
					}
					const { by, workspace, session } = row.approval;
					return { by, workspace, ...(session ? { session } : {}) };
				}, ctx),
			suspend: ({ workflow, nextAt }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(definitions, { workflow });
					// A re-approval always puts the slot in the future. Never clear a replacement.
					if (nextAt > NO_TIME && row?.nextAt === nextAt)
						tx.update(definitions, { workflow }, { approval: null, nextAt: NO_TIME, updatedAt: epochNow() });
					return null;
				}, ctx),
			hookOwner: ({ workflow, digest }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(definitions, { workflow });
					if (!row?.approval || !matches(row.approval.digest, digest)) return null;
					const { by, workspace, session } = row.approval;
					return { by, workspace, ...(session ? { session } : {}) };
				}, ctx),
			suspendHook: ({ workflow, digest }, ctx) =>
				self.tx(async (tx) => {
					// Rotation can replace the approval while the runner is checking Manage.
					const row = await tx.get(definitions, { workflow });
					if (!row?.approval || !matches(row.approval.digest, digest)) return false;
					tx.update(definitions, { workflow }, { approval: null, updatedAt: epochNow() });
					return true;
				}, ctx),
			begin: ({ workflow, request, now, lookupOnly }, ctx) =>
				self.tx(async (tx): Promise<Receipt> => {
					const row = await tx.get(definitions, { workflow });
					if (!row) return { kind: "missing" };
					const { approval, revision, graph, nextAt } = row;
					const start = trigger(graph);
					let by: Source, workspace: WorkspaceId, key: string;
					let session: SessionId | undefined;
					if (request.kind === "webhook" || request.kind === "schedule") {
						if (!approval || request.kind !== start?.mode) return { kind: "missing" };
						by = approval.by;
						workspace = approval.workspace;
						session = approval.session;
						if (!session && graph.nodes.some((n) => n.kind === "agent")) return { kind: "missing" };
						if (request.kind === "webhook") {
							if (!matches(approval.digest, request.digest)) return { kind: "missing" };
							key = `hook:${revision}:${request.delivery}`;
						} else {
							if (lookupOnly) return { kind: "busy" };
							if (nextAt === NO_TIME || now < nextAt) return { kind: "missing" };
							tx.update(definitions, { workflow }, { nextAt: following(nextAt, now, start.everyMinutes ?? 1) });
							key = `due:${nextAt}`;
						}
					} else {
						const { launch } = request;
						by = request.by;
						workspace = request.workspace;
						checkRevision(revision, launch.revision);
						if (
							request.kind === "chat" &&
							(start?.mode !== "chat" || by.kind !== "agent" || !launch.event?.trim())
						)
							refuse("A chat trigger needs a message from a session agent.");
						key = launch.requestId ? `${request.kind}:${revision}:${launch.requestId}` : "";
					}
					const owner = callerKeyOf(callerOf(by));
					let busy = false;
					const remove: string[] = [];
					let oldest = "";
					let count = 0;
					// Bound the retry window and retention together. A replay finds its receipt even if a later run is active.
					for await (const old of tx.rows(
						runs,
						query(Runs)
							.where((c) => eq(c.workflow, workflow))
							.orderBy((c) => c.run, "desc"),
					)) {
						if (key && old.owner === owner && old.request === key) return { kind: "duplicate", run: old.run };
						if (old.active) busy = true;
						if (++count >= KEEP) remove.push(old.run);
						else oldest = old.run;
					}
					if (busy || lookupOnly) return { kind: "busy" };
					let steps: ReturnType<typeof plan>;
					try {
						steps =
							request.kind === "manual" || request.kind === "chat"
								? prepare(graph, request.launch.inputs ?? [], request.launch.event)
								: plan(graph);
					} catch (error) {
						refuse(error instanceof Error ? error.message : "Invalid input.");
					}
					const run = uuidv7();
					const report = pending(steps, run, revision, request.kind, now);
					for (const stale of remove) tx.delete(runs, { run: stale });
					// Run IDs sort by time. This also clears links whose runs an earlier release pruned without them.
					if (remove.length) tx.deleteWhere(sessions, (c) => and(eq(c.workflow, workflow), lt(c.run, oldest)));
					tx.put(runs, { workflow, owner, run, request: key, active: true, report });
					return {
						kind: "accepted",
						claim: { workflow, by, workspace, ...(session ? { session } : {}), graph, report },
					};
				}, ctx),
			update: ({ run, workflow, owner, change }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(runs, { run });
					if (!row || row.workflow !== workflow || !row.active || (owner !== undefined && row.owner !== owner))
						return false;
					const report = transition(row.report, change, epochNow());
					if (report === row.report) return false;
					tx.update(runs, { run }, { report, active: report.state === "running" });
					return true;
				}, ctx),
			link: ({ workflow, session }, ctx) =>
				self.tx(async (tx) => {
					const { run, step: id } = session;
					const row = await tx.get(runs, { run });
					const step = row?.report.steps.find((step) => step.id === id);
					// The link may land after its step has ended. It names a step that did start, once.
					if (row?.workflow !== workflow || step?.kind !== "agent" || step.startedAt === NO_TIME) return false;
					if (await tx.get(sessions, { run, step: id })) return false;
					tx.put(sessions, { workflow, owner: row.owner, ...session });
					return true;
				}, ctx),
			interrupt: (_args, ctx) =>
				self.tx(async (tx) => {
					for await (const row of tx.rows(
						runs,
						query(Runs).where((c) => eq(c.active, true)),
					)) {
						tx.update(
							runs,
							{ run: row.run },
							{ active: false, report: transition(row.report, { kind: "interrupt" }, epochNow()) },
						);
					}
					return null;
				}, ctx),
			forget: ({ workflow }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(definitions, { workflow });
					tx.deleteWhere(runs, (c) => eq(c.workflow, workflow));
					tx.deleteWhere(sessions, (c) => eq(c.workflow, workflow));
					return null;
				}, ctx),
		};
	});
}
