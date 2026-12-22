// A run's own Git worktree: a new folder checked out from the task's folder at its current commit, so the run never
// touches work in progress there.

import {
	type Caller,
	type Context,
	type Ctx,
	invalid,
	type PiRoamPrincipal,
	PluginError,
	type Reference,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import type { Things } from "@earendil-works/pi-roam/v1/server";
import {
	checkMachine,
	type MachineKeep,
	machineAnswer,
	machineScratch,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { messages } from "./messages.ts";
import { scheduledPlugin } from "./plugin.ts";

/** Where a worktree is made: the place its session will be in, whom it is for, and the machines' connections. */
export type WorktreeFor = {
	readonly things: Reference<typeof Things>;
	readonly keep: MachineKeep;
	readonly workspace: WorkspaceId;
	readonly caller: Caller;
};

/**
 * Makes a worktree of `source`'s repository, detached at its current commit, in a scratch folder named `name` on the
 * same machine; answers where. Refused where `caller` may not work on the machine, or in Git's words.
 */
export async function makeWorktree(
	{ things, keep, workspace, caller }: WorktreeFor,
	source: Location,
	name: string,
	root: Ctx<PiRoamPrincipal>,
): Promise<Location> {
	const { machine } = source;
	checkMachine(machine, caller, await machineAnswer(things, workspace, machine, caller, root));
	const folder = await machineScratch(workspace, machine, name, root);
	const host = await reachMachine(things, keep, workspace, machine, root);
	if (folder === null || host === undefined) throw invalid("args", `scheduled: machine ${machine} isn't there`);
	await git(host.env, ["-C", source.folder, "worktree", "add", "--detach", folder], root);
	return { machine, folder };
}

type Env = NonNullable<Awaited<ReturnType<typeof reachMachine>>>["env"];

/** Runs Git; its complaint is the refusal's. */
async function git(env: Env, args: readonly string[], context: Context): Promise<void> {
	let said = "";
	const onOutput = (text: string) => {
		said = (said + text).slice(-2_000);
	};
	const ran = await env.exec(["git", ...args], { onOutput }, context);
	if (ran.ok && ran.value.exitCode === 0) return;
	const complaint = ran.ok ? said.trim() : ran.error.message;
	throw new PluginError(scheduledPlugin.id("worktree"), complaint, { message: messages.message("noWorktree") });
}
