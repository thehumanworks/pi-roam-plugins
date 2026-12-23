import {
	type Ctx,
	callerKeyOf,
	type PiRoamPrincipal,
	reportError,
	type SessionId,
	type Source,
	sessionOf,
	until,
	uuidv7,
	Workspace,
	type WorkspaceId,
	withAbortSignal,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { callerOf, makeWorkspace, SessionAccess, Things, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { AgentSession } from "./contract.ts";
import { agentProblems, WorkflowAgent } from "./own.ts";
import type { Invocation } from "./schema.ts";

class LaunchFailure extends Error {}

/** Told where Durable keeps a step's conversation, before its prompt is sent. */
export type Opened = (session: AgentSession) => Promise<void>;

type Actor = Extract<Source, { kind: "person" | "agent" }>;

/** One lazy session selection per run, one isolated conversation per invocation. The caller owns the run's lifetime. */
export function createAgentRunner(
	workspace: WorkspaceId,
	by: Source,
	run: string,
	root: Ctx<PiRoamPrincipal>,
	approvedSession?: SessionId,
): (input: Invocation, opened?: Opened) => Promise<string> {
	let target: Promise<SessionId> | undefined;
	return async (input, opened) => {
		try {
			root.abortSignal?.throwIfAborted();
			if (root.principal?.kind !== "server" || (by.kind !== "agent" && by.kind !== "person")) {
				throw new LaunchFailure("This workflow needs an authorized person or session agent to run it.");
			}
			if (approvedSession) {
				if (by.kind !== "person" || !(await approvedSessionValid(workspace, approvedSession, by, root))) {
					throw new LaunchFailure("The approved execution session is no longer available.");
				}
				return await onSession(approvedSession, by, input, root, opened);
			}
			target ??= targetSession(workspace, by, run, root);
			return await onSession(await target, by, input, root, opened);
		} catch (error) {
			if (root.abortSignal?.aborted) throw new Error(agentProblems.stopped);
			if (error instanceof LaunchFailure) throw new Error(error.message);
			// Do not include a Chord error cause, provider payload, or caller-supplied text in run history.
			throw new Error(
				"Pi could not start the agent step. Check session access and make sure the chosen model is available.",
			);
		}
	};
}

// Only explicit human activation may provision a session for unattended runs.
// The server stores this binding privately, never in an imported or shared graph.
export async function automationSession(
	workspace: WorkspaceId,
	by: Extract<Source, { kind: "person" }>,
	workflow: string,
	ctx: Ctx<PiRoamPrincipal>,
) {
	const session = await targetSession(workspace, by, workflow, ctx, true);
	if (!(await approvedSessionValid(workspace, session, by, ctx)))
		throw new LaunchFailure("You need Send permission in the execution session.");
	return session;
}

export async function approvedSessionValid(
	workspace: WorkspaceId,
	session: SessionId,
	by: Extract<Source, { kind: "person" }>,
	ctx: Ctx<PiRoamPrincipal>,
) {
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKeyOf(callerOf(by)) });
	try {
		const answer = await until(access.answer, (value) => value !== undefined, ctx);
		if (!answer?.ticks.includes("send")) return false;
	} finally {
		access.release();
	}
	if (session === workspace) return true;
	const child = await ctx.get(Workspace, { workspace: session });
	try {
		const info = child.info.value;
		return info.present && info.kind === SessionWorkspace.name && info.parent === workspace && info.private;
	} finally {
		child.release();
	}
}

async function targetSession(
	workspace: WorkspaceId,
	by: Actor,
	run: string,
	root: Ctx<PiRoamPrincipal>,
	automatic = false,
): Promise<SessionId> {
	const place = await root.get(WorkspaceKindOf, { workspace });
	const kind = await until(place.kind, () => true, root).finally(() => place.release());
	if (kind === null) throw new LaunchFailure("The workflow's workspace is no longer available.");
	if (kind === SessionWorkspace.name) return sessionOf(workspace);
	// The source worker already owns its models. Never lend it an unrelated chat's authority or make a broader
	// worker for it. The caller checks the workflow Run tick against this source independently of session access.
	if (by.kind === "agent") return by.session;

	const things = await root.get(Things, {});
	try {
		const grant = await things.answerOf({ workspace, thing: workspace, callerKey: callerKeyOf(callerOf(by)) }, root);
		if (grant?.makes?.includes(SessionWorkspace.name) !== true) {
			throw new LaunchFailure(
				"You cannot start a Pi session here. Ask a workspace admin for permission to create sessions.",
			);
		}
		const name = automatic ? `Workflow automation ${run.slice(-8)}` : `Workflow run ${run.slice(-8)}`;
		const created = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace,
				name,
				// Pi inherits the workspace default (including null). Overrides belong to one step only.
				input: { shared: false, location: null },
				by,
			},
			root,
		);
		return sessionOf(created.workspace);
	} finally {
		things.release();
	}
}

async function onSession(
	session: SessionId,
	by: Actor,
	input: Invocation,
	root: Ctx<PiRoamPrincipal>,
	opened?: Opened,
): Promise<string> {
	if (by.kind === "agent" && session !== by.session) {
		throw new LaunchFailure(
			"A session agent may only run workflow steps in its own session. Ask a person who can send in this session to run it.",
		);
	}
	const access = await root.get(SessionAccess, { session, callerKey: callerKeyOf(callerOf(by)) });
	const { context: watching, cancel } = withCancel(root);
	const revoked = new AbortController();
	const canRun = (answer: { readonly ticks: readonly string[] } | null) =>
		answer?.ticks.includes(by.kind === "person" ? "send" : "read") === true;
	const forbidden = () =>
		new LaunchFailure("You cannot send to this session's agent. Ask a session admin for access and try again.");
	try {
		if (!canRun(await until(access.answer, (value) => value !== undefined, watching))) throw forbidden();
		// If the actor loses the tick while the remote call is in progress, cancel the worker's matching invocation.
		void until(access.answer, (value) => value !== undefined && !canRun(value), watching).then(
			() => revoked.abort(),
			() => {
				if (!watching.abortSignal?.aborted) revoked.abort();
			},
		);
		const ctx = withAbortSignal(revoked.signal, root);
		const agent = await root.get(WorkflowAgent, { session });
		try {
			const attempt = uuidv7();
			// Following the conversation is only a view of the step: its answer never waits for the link or fails with
			// it. The worker answers `opened` before `run`, so observing ends with this call.
			if (opened)
				void agent
					.opened({ attempt }, withAbortSignal(revoked.signal, watching))
					.then((conversation) => (conversation === null ? undefined : opened({ session, conversation })))
					.catch((error: unknown) => {
						if (!watching.abortSignal?.aborted && !revoked.signal.aborted)
							reportError("workflows: could not link a step's session", error, root);
					});
			const result = await agent.run({ attempt, input }, ctx);
			if (revoked.signal.aborted) throw forbidden();
			if (result.kind === "failed") throw new LaunchFailure(agentProblems[result.problem]);
			return result.text;
		} finally {
			agent.release();
		}
	} catch (error) {
		if (revoked.signal.aborted) throw forbidden();
		throw error;
	} finally {
		cancel();
		access.release();
	}
}
