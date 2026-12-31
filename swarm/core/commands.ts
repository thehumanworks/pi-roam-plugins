import type { Limits } from "./types.ts";

export const guidance =
	"Use swarm_start to delegate a finite plan with named, disjoint tasks. Give each worker a self-contained brief and file ownership. Use after for required handoffs. Enable shared for optional live notes with swarm_board. Check failures and verify outputs before synthesizing. With wait false, keep the run id and call swarm_wait before relying on results.";
export function swarmPrompt(goal: string) {
	return [guidance, goal.trim() || "Apply this to the current task."].join("\n\n");
}
export function parseLimits(args: string): Limits {
	const result: Limits = {};
	if (args.trim() === "reset") return result;
	for (const token of args.trim().split(/\s+/)) {
		const match = /^(workers|parallel|turns)=([1-9]\d*)$/.exec(token);
		if (!match || !Number.isSafeInteger(Number(match[2])))
			throw new Error("Use /swarm limits workers=5 parallel=2 turns=8 or /swarm limits reset");
		const key = match[1] as keyof Limits;
		if (key in result) throw new Error(`Repeated limit: ${key}`);
		result[key] = Number(match[2]);
	}
	return result;
}
