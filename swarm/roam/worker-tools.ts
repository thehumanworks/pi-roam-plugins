import { arr, bool, described, obj, opt, str } from "@earendil-works/pi-roam/v1";
import type { Harness } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { guidance } from "../core/commands.ts";
import type { Engine } from "../core/types.ts";

const required = str({ min: 1 });
const assignment = obj({
	name: described(required, "Unique worker name."),
	task: described(required, "Self-contained assignment, output and write scope."),
	after: opt(described(arr(required), "Workers whose answers are required before this task starts.")),
});
const start = obj({
	goal: required,
	context: opt(described(str(), "Common brief for all workers.")),
	workers: arr(assignment),
	shared: opt(described(bool(), "Allow workers to read and post optional notes on this run’s board.")),
	wait: opt(described(bool(), "Wait for completion (default true). Set false to return the run ID immediately.")),
});
const run = obj({ id: required });
const direct = { direct: true, replay: "safe" } as const;
const main = { ...direct, scope: "main" } as const;

function output(value: unknown) {
	return { output: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

export function swarmTools(engine: Engine, harness: () => Harness) {
	return [
		defineTool({
			...main,
			name: "swarm_start",
			description: guidance,
			parameters: start,
			execute: async (args, api, ctx) =>
				output(await engine.start(harness(), api.conversationId, String(api.taskId), args, ctx)),
		}),
		defineTool({
			...main,
			name: "swarm_status",
			description: "Inspect one run or list this session’s runs, including worker answers and notes.",
			parameters: obj({ id: opt(required) }),
			execute: async ({ id }, _api, ctx) => output(await engine.status(harness(), id, ctx)),
		}),
		defineTool({
			...main,
			name: "swarm_wait",
			description: "Wait for a run’s final report. Interrupting this wait leaves the workers running.",
			parameters: run,
			execute: async ({ id }, _api, ctx) => output(await engine.wait(harness(), id, ctx)),
		}),
		defineTool({
			...main,
			name: "swarm_cancel",
			description: "Cancel unfinished work in a run and keep its completed results.",
			parameters: run,
			execute: async ({ id }, _api, ctx) => output(await engine.cancel(harness(), id, ctx)),
		}),
		defineTool({
			...direct,
			name: "swarm_board",
			description:
				"For workers in a shared swarm only. Read the run’s current notes, optionally posting one first. Never wait for another worker to post.",
			parameters: obj({ text: opt(required) }),
			execute: async ({ text }, api, ctx) =>
				output(
					await engine.board(
						harness(),
						api.conversationId,
						ctx,
						text === undefined ? undefined : { key: String(api.taskId), text },
					),
				),
		}),
	];
}
