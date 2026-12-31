import { BACKGROUND_CONTEXT as background, withAbortSignal } from "@earendil-works/chord/context";
import type { ExtensionAPI, ExtensionContext, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { type Static, type TSchema, Type } from "typebox";
import { type Session, sessions } from "./cli/session.ts";
import { guidance, parseLimits, swarmPrompt } from "./core/commands.ts";
import type { Context, Report } from "./core/types.ts";

const wait = Type.Optional(
	Type.Boolean({ description: "Wait for all workers (default true). False returns a run ID immediately." }),
);
const id = Type.String({ description: "Run ID returned by swarm_start or subagent" });
const plan = Type.Object({
	goal: Type.String(),
	context: Type.Optional(
		Type.String({ description: "Common brief for every worker. Parent messages are not copied." }),
	),
	shared: Type.Optional(Type.Boolean({ description: "Enable live notes via swarm_board for this run." })),
	workers: Type.Array(
		Type.Object({
			name: Type.String({ description: "Unique worker name" }),
			task: Type.String({ description: "Self-contained assignment with file ownership and expected output" }),
			after: Type.Optional(
				Type.Array(Type.String(), { description: "Worker names whose answers this assignment requires" }),
			),
		}),
		{ minItems: 1 },
	),
	wait,
});

export default function swarm(pi: ExtensionAPI) {
	const { current, limits: sessionLimits, empty } = sessions(pi);
	function tool<T extends TSchema>(
		name: string,
		description: string,
		parameters: T,
		run: (
			session: Session,
			args: Static<T>,
			context: Context,
			caller: ExtensionToolContext,
			key: string,
		) => Promise<Report | Report[]>,
	) {
		pi.registerTool({
			name,
			label: name,
			description,
			parameters,
			exposure: "model-only",
			async execute(callId, args, signal, _update, caller) {
				signal?.throwIfAborted();
				const session = await current(caller);
				session.attach(caller);
				const context = signal ? withAbortSignal(signal, background) : background;
				const details = await run(session, args, context, caller, callId);
				return { content: [{ type: "text", text: JSON.stringify(details) }], details };
			},
		});
	}
	tool("swarm_start", guidance, plan, (session, args, context, caller, key) =>
		session.start(caller, key, args, context),
	);
	tool(
		"subagent",
		"Delegate one self-contained task to a fresh worker in this working directory.",
		Type.Object({ task: Type.String(), wait }),
		(session, { task, wait }, context, caller, key) =>
			session.start(caller, key, { goal: task, workers: [{ name: "agent", task }], wait }, context),
	);
	tool(
		"swarm_status",
		"Inspect one swarm or list all runs in this session.",
		Type.Object({ id: Type.Optional(id) }),
		({ engine, h }, { id }, context) => engine.status(h, id, context),
	);
	tool(
		"swarm_wait",
		"Wait for a swarm to finish and return worker results. Interrupting a wait leaves the run active.",
		Type.Object({ id }),
		({ engine, h }, { id }, context) => engine.wait(h, id, context),
	);
	tool(
		"swarm_cancel",
		"Stop a swarm and its unfinished workers.",
		Type.Object({ id }),
		({ engine, h }, { id }, context) => engine.cancel(h, id, context),
	);

	// Pi dispatches registered commands before input hooks. A print command
	// that calls sendUserMessage() exits before that asynchronous turn starts.
	// Transform the original input there so Pi awaits it and retains attachments.
	pi.on("session_start", (_, ctx) => {
		if (ctx.mode === "print" || ctx.mode === "json") return;
		pi.registerCommand("swarm", {
			description:
				"Delegate a goal, inspect status [id], cancel <id>, or replace limits [workers=N parallel=N turns=N | reset]",
			async handler(args, caller) {
				const prompt = await command(args, caller);
				if (prompt) pi.sendUserMessage(prompt, { deliverAs: "followUp" });
			},
		});
	});
	pi.on("input", async (event, ctx) => {
		if (ctx.mode !== "print" && ctx.mode !== "json") return;
		if (event.source === "extension" || !/^\/swarm(?:\s|$)/.test(event.text)) return;
		const prompt = await command(event.text.slice("/swarm".length), ctx);
		return prompt ? { action: "transform", text: prompt } : { action: "handled" };
	});
	async function command(args: string, ctx: ExtensionContext) {
		const [action, ...rest] = args.trim().split(/\s+/);
		if (action !== "limits" && action !== "status" && action !== "cancel") return swarmPrompt(args);
		function notify(text: string, level: "info" | "error" = "info") {
			if (ctx.mode === "print" || ctx.mode === "json") process.stderr.write(`${text}\n`);
			else ctx.ui.notify(text, level);
		}
		try {
			if (action === "limits") {
				const set = rest.length ? parseLimits(rest.join(" ")) : undefined;
				const limits = await sessionLimits(ctx, set);
				notify(`Swarm limits ${Object.keys(limits).length ? JSON.stringify(limits) : "unset"}`, "info");
				return;
			}
			if (rest.length > 1 || (action === "cancel" && !rest[0]))
				throw new Error("Use /swarm status [id] or /swarm cancel <id>");
			if (empty(ctx)) return notify("No swarm runs in this session.");
			const { h, engine } = await current(ctx);
			const reports =
				action === "status"
					? await engine.status(h, rest[0], background)
					: [await engine.cancel(h, rest[0]!, background)];
			const lines = reports.map(
				(r) => `${r.id} ${r.status} · ${r.goal}\n${r.workers.map((w) => `${w.name} ${w.status}`).join(", ")}`,
			);
			notify(lines.join("\n") || "No swarm runs in this session.", "info");
		} catch (error) {
			notify(error instanceof Error ? error.message : String(error), "error");
		}
	}
}
