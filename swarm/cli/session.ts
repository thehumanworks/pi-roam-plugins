import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { awaitWithContext, BACKGROUND_CONTEXT as background } from "@earendil-works/chord/context";
import { createModels, type Models } from "@earendil-works/pi-ai/models";
import type { ExtensionAPI, ExtensionContext, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import * as d from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Type } from "typebox";
import { createEngine } from "../core/engine.ts";
import type { Context, Limits, Report, Start } from "../core/types.ts";

// Keep all authentication and provider selection in Pi. The facade's stream has
// the same event protocol, but its private fields belong to the host's pi-ai.
function sessionModels(ctx: ExtensionContext): Models {
	const models = createModels();
	// --model can explicitly select a model outside the cycling list.
	models.getModel = (provider, id) => ctx.modelRegistry.find(provider, id);
	models.streamSimple = (model, transcript, options) =>
		ctx.modelRegistry.streamSimple(model, transcript, options) as unknown as ReturnType<Models["streamSimple"]>;
	models.completeSimple = (...args) => models.streamSimple(...args).result();
	return models;
}

// Durable serializes commits inside one harness. A SQLite writer transaction on
// a sibling file excludes a second harness, even across processes. The OS drops
// ownership on crash. Never unlink the lock file while another opener may race.
async function storage(path?: string) {
	if (!path) return { store: new d.MemoryStorage(), unlock() {} };
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const lock = new DatabaseSync(`${path}.lock`);
	try {
		lock.exec("BEGIN IMMEDIATE");
	} catch (cause) {
		lock.close();
		throw new Error("Cannot lock swarm state. Close any other Pi process using this session.", { cause });
	}
	try {
		closeSync(openSync(path, "a", 0o600));
		return { store: await openNodeSqliteStorage(path), unlock: () => lock.close() };
	} catch (error) {
		lock.close();
		throw error;
	}
}

const coding = new Set(["read", "bash", "edit", "write", "grep", "find", "ls"]);
function snapshot(pi: ExtensionAPI, ctx: ExtensionToolContext) {
	const model = ctx.model;
	if (!model) throw new Error("Select a Pi model before starting a swarm.");
	const active = pi.getActiveTools();
	return {
		model: { provider: model.provider, modelId: model.id },
		thinkingLevel: ctx.thinkingLevel ?? pi.getThinkingLevel(),
		cwd: ctx.cwd,
		instructions:
			ctx.getSystemPrompt() +
			"\n\nYou are a worker. Use only tools declared in this conversation. Do not delegate further.",
		tools: ctx.tools.map((t) => t.name).filter((name) => coding.has(name) && active.includes(name)),
	};
}

async function open(pi: ExtensionAPI, ctx: ExtensionContext, path?: string, initial?: Limits) {
	let h: d.Harness;
	// Only a Pi tool invocation exposes the permission-checked nested tool API.
	// Recovered workers can generate immediately and wait here for reattachment.
	const recovered = Promise.withResolvers<ExtensionToolContext>();
	// Pi attributes nested calls to the invocation that issued them. Keep its
	// context until the run ends, including after wait:false or an interrupted wait.
	const callers = new Map<string | d.ConversationId, ExtensionToolContext>();
	const tools: d.ToolRegistration[] = pi
		.getAllTools()
		.filter((t) => coding.has(t.name))
		.map(({ name, description, parameters }) => ({
			name,
			description,
			parameters,
			async execute(args, api, context) {
				const caller = callers.get(api.conversationId) ?? (await awaitWithContext(recovered.promise, context));
				const agent = await api.agent(context);
				if (
					agent.cwd !== caller.cwd ||
					!pi.getActiveTools().includes(name) ||
					!caller.tools.some((t) => t.name === name)
				) {
					throw new Error(`Tool is unavailable in the current Pi session: ${name}`);
				}
				const { result, isError } = await caller.executeTool(name, args, { signal: context.abortSignal });
				return { output: result.content, isError };
			},
		}));
	const engine = createEngine(d, {
		async prepare({ conversation, shared, policy }, context) {
			const choice = policy as ReturnType<typeof snapshot> | undefined;
			if (!choice || choice.cwd !== ctx.cwd) throw new Error("Reopen the swarm in its original working directory.");
			const caller = typeof policy?.key === "string" && callers.get(policy.key);
			if (caller) callers.set(conversation, caller);
			const selected = tools.filter((t) => choice.tools.includes(t.name) && pi.getActiveTools().includes(t.name));
			if (shared) selected.push(board);
			await h.commit((tx) => d.configure(tx, conversation, { ...choice, tools: selected }), context);
		},
	});
	const board = d.defineTool({
		name: "swarm_board",
		description: "Read the run's notes, or post text and return the latest notes.",
		parameters: Type.Object({ text: Type.Optional(Type.String()) }),
		replay: "safe",
		async execute({ text }, api, context) {
			const post = text === undefined ? undefined : { key: String(api.taskId), text };
			const notes = await engine.board(h, api.conversationId, context, post);
			return { output: [{ type: "text", text: JSON.stringify(notes) }] };
		},
	});
	const registry = d.createRegistry();
	registry.install(engine.extension);
	registry.install({ name: "swarm.cli", tools: [...tools, board] });
	const models = sessionModels(ctx);
	const { store, unlock } = await storage(path);
	try {
		h = await d.Harness.open(store, { models, registry }, background);
	} catch (error) {
		unlock();
		throw error;
	}
	void h.closed.then(unlock);
	try {
		const root = await h.root(background);
		if (initial) await engine.limits(h, background, initial);
		h.resume();
		return {
			h,
			engine,
			attach: recovered.resolve,
			async start(caller: ExtensionToolContext, callId: string, plan: Start, context: Context) {
				const key = `${caller.sessionManager.getLeafId()}/${callId}`;
				const policy = { ...snapshot(pi, caller), key };
				callers.set(key, caller);
				function release() {
					for (const [id, owner] of callers) if (owner === caller) callers.delete(id);
				}
				let run: Report;
				try {
					run = await engine.start(h, root.id, key, { ...plan, wait: false }, context, policy);
				} catch (error) {
					release();
					throw error;
				}
				const done = engine.wait(h, run.id, background);
				void done.then(release, release);
				return plan.wait === false ? run : awaitWithContext(done, context);
			},
		};
	} catch (error) {
		await h.close(background);
		throw error;
	}
}

function database(ctx: ExtensionContext) {
	const file = ctx.sessionManager.getSessionFile();
	return file ? `${file}.${encodeURIComponent(ctx.sessionManager.getSessionId())}.swarm.sqlite` : undefined;
}

export type Session = Awaited<ReturnType<typeof open>>;

export function sessions(pi: ExtensionAPI) {
	let active: ReturnType<typeof open> | undefined;
	// Pi allocates the path and ID up front but only writes the session at
	// the first user or assistant message. Keep limits in memory until then.
	let staged: Limits | undefined;
	function empty(ctx: ExtensionContext) {
		const file = ctx.sessionManager.getSessionFile();
		return !active && !!file && !existsSync(file);
	}
	async function limits(ctx: ExtensionContext, set?: Limits) {
		if (empty(ctx)) {
			if (set) staged = set;
			return staged ?? {};
		}
		const { h, engine } = await current(ctx);
		return engine.limits(h, background, set);
	}
	function current(ctx: ExtensionContext) {
		if (!active) {
			const pending = open(pi, ctx, database(ctx), staged);
			active = pending;
			const reset = () => {
				if (active === pending) active = undefined;
			};
			void pending.then(({ h }) => {
				staged = undefined;
				return h.closed.then(reset);
			}, reset);
		}
		return active;
	}
	pi.on("session_start", async (_, ctx) => {
		const file = database(ctx);
		if (file && existsSync(file)) await current(ctx);
	});
	pi.on("message_end", async ({ message }, ctx) => {
		if (staged && (message.role === "user" || message.role === "assistant")) await current(ctx);
	});
	pi.on("session_shutdown", async () => {
		const pending = active;
		active = undefined;
		staged = undefined;
		if (pending) await (await pending).h.close(background);
	});
	return { current, limits, empty };
}
