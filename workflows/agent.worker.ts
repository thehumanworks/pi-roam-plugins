import {
	allow,
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	constant,
	contribute,
	deny,
	type FacetHost,
	type PiRoamPrincipal,
	type SessionId,
	until,
	uuidv7,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey, type ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import {
	type Conversation,
	configure,
	defineExtension,
	defineTask,
	type ImageContent,
	ROOT_CONVERSATION_ID,
	SubmissionSettled,
	type TaskId,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { validateImage } from "./image.ts";
import { type AgentProblem, WorkflowAgent } from "./own.ts";
import { workflowsPlugin } from "./plugin.ts";
import { type Image, type Invocation, MAX_RESULT } from "./schema.ts";

const PREPARE_MS = 25_000;
const KEPT_ATTEMPTS = 64;

class StepFailure extends Error {
	readonly problem: AgentProblem;
	constructor(problem: AgentProblem) {
		super(problem);
		this.problem = problem;
	}
}

// A workflow is not resumed by the server. Keep the generation below a live owner until
// settlement, so Durable marks the entire subtree aborted *before* scheduling after a restart.
// The background owner carries no prompt and neither blocks nor joins the chat's own turn.
const StepOwner = defineTask<null, { phase: "wait" } | { phase: "done" }, null>({
	name: workflowsPlugin.id("step-owner"),
	version: 1,
	initial: () => ({ phase: "wait" }),
	phases: {
		wait: (_task, runtime, ctx) =>
			runtime.commit(
				() => ({
					status: "sleeping",
					signals: [SubmissionSettled.key("answer")],
					checkpoint: { phase: "done" },
				}),
				ctx,
			),
		done: (_task, runtime, ctx) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx),
	},
	abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

export function serveAgent(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, workflowsPlugin.id("tasks"), (self) => {
		self.contribute(HarnessPlugins, [defineExtension({ name: workflowsPlugin.id("tasks"), tasks: [StepOwner] })]);
	});
	host.serve(
		WorkflowAgent,
		({ session }, _principal, _admission, self) => {
			const harness = self.registry(SessionHarness);
			const settings = self.registry(SessionSettings);
			const runtime = self.registry(WorkerRuntime);
			// The two calls of one attempt can arrive in either order, so its answer outlives the run for a while.
			// Only finished attempts are ever dropped, oldest first.
			const attempts = new Map<string, Attempt>();
			const finished: string[] = [];
			const attemptOf = (id: string) => {
				const attempt = attempts.get(id) ?? { opened: Promise.withResolvers(), started: false };
				attempts.set(id, attempt);
				return attempt;
			};
			const finish = (id: string, attempt: Attempt) => {
				attempt.opened.resolve(null);
				finished.push(id);
				if (finished.length > KEPT_ATTEMPTS) attempts.delete(finished.shift() ?? "");
			};
			return {
				opened: async ({ attempt: id }, ctx) => {
					const signal = ctx.abortSignal;
					if (signal?.aborted) return null;
					const attempt = attemptOf(id);
					const stopped = Promise.withResolvers<null>();
					const stop = () => stopped.resolve(null);
					signal?.addEventListener("abort", stop, { once: true });
					try {
						return await Promise.race([attempt.opened.promise, stopped.promise]);
					} finally {
						signal?.removeEventListener("abort", stop);
						if (!attempt.started) attempts.delete(id);
					}
				},
				run: async ({ attempt: id, input }, ctx) => {
					const attempt = attemptOf(id);
					attempt.started = true;
					try {
						const images = input.images.map(imageContent);
						const prep = withAbortSignal(AbortSignal.timeout(PREPARE_MS), ctx);
						const model = await runtime.value.host.root(async (worker) => {
							const ready = await until(settings, (value) => value !== undefined, worker);
							if (ready?.known !== true || ready.ended) throw new StepFailure("closed");
							const choice = input.node.model ?? ready.model;
							if (choice === null) throw new StepFailure("noModel");
							await checkModel(session, choice, images.length > 0, worker);
							return choice;
						}, prep);
						const open = await until(harness, (value) => value !== undefined, prep);
						if (open === undefined || open.closing) throw new StepFailure("closed");
						await open.ready(prep);
						const now = settings.value;
						if (now?.known !== true || now.ended) throw new StepFailure("closed");
						if (
							!sameModel(now.model, model) &&
							![...now.conversations.values()].some((own) => sameModel(own.model, model))
						) {
							await warmModel(open, model, prep, async (key) => {
								await until(
									settings,
									(value) => value?.known === true && sameModel(value.conversations.get(key)?.model, model),
									prep,
								);
							});
							await open.ready(prep);
						}
						const text = await isolatedStep(open, model, input, images, attempt.opened.resolve, prep, ctx);
						return { kind: "answered" as const, text };
					} catch (error) {
						return {
							kind: "failed" as const,
							problem: ctx.abortSignal?.aborted
								? "stopped"
								: error instanceof StepFailure
									? error.problem
									: "failed",
						};
					} finally {
						finish(id, attempt);
					}
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "server" ? allow({}) : deny("Only the workflow server can run an agent step.")),
		},
	);
}

type Attempt = { opened: PromiseWithResolvers<ConversationKey | null>; started: boolean };

function sameModel(left: ModelChoice | null | undefined, right: ModelChoice): boolean {
	return left?.provider === right.provider && left.model === right.model;
}

// Pi's provider worker only loads chat models named in SessionSettings. Give it an empty
// model registration, not the workflow's conversation: named subagents inherit session
// extensions, so they must never receive the workflow's instructions, text, or images.
async function warmModel(
	open: OpenHarness,
	model: ModelChoice,
	context: Context,
	ready: (key: ReturnType<typeof conversationKey>) => Promise<void>,
): Promise<void> {
	const agent = open.objects?.agent;
	const spawn = agent === undefined ? undefined : withTicks(agent, "spawn");
	const archive = agent === undefined ? undefined : withTicks(agent, "archive");
	if (spawn === undefined || archive === undefined) throw new StepFailure("modelUnavailable");
	const empty = await open.durable.createConversation(
		{ ownership: { kind: "ownerless" }, agent: { extensions: [], tools: [], modelTools: [], maxTurns: 1 } },
		context,
	);
	const key = conversationKey(empty.id);
	if (key === spawn.main.value) throw new StepFailure("isolation");
	let added = false;
	try {
		await spawn.addAgent({ conversation: key, name: `Workflow model ${uuidv7()}`, model, tools: [] }, context);
		added = true;
	} catch {
		throw new StepFailure("modelUnavailable");
	} finally {
		// A cancelled add may have committed. Archived choices still name their models for the provider.
		await archive
			.archiveAgent(
				{ conversation: key, archived: true },
				withAbortSignal(AbortSignal.timeout(5_000), BACKGROUND_CONTEXT),
			)
			.catch(() => {
				if (added) throw new StepFailure("modelUnavailable");
			});
	}
	await ready(key);
}

async function checkModel(
	session: SessionId,
	choice: ModelChoice,
	images: boolean,
	worker: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const definition = await (async (): Promise<unknown> => {
		const models = await worker.get(SessionModels, { workspace: session, agents: "own" });
		await until(models.complete, (complete) => complete, worker);
		const read = withTicks(models, "worker");
		return read?.definition({ provider: choice.provider, model: choice.model }, worker);
	})().catch(() => {
		throw new StepFailure("modelUnavailable");
	});
	if (
		typeof definition !== "object" ||
		definition === null ||
		("type" in definition && definition.type !== "chat" && definition.type !== undefined)
	) {
		throw new StepFailure("modelUnavailable");
	}
	if (
		images &&
		(!("input" in definition) || !Array.isArray(definition.input) || !definition.input.includes("image"))
	) {
		throw new StepFailure("imageUnsupported");
	}
}

async function isolatedStep(
	open: OpenHarness,
	model: ModelChoice,
	input: Invocation,
	images: readonly ImageContent[],
	opened: (conversation: ConversationKey) => void,
	prep: Context,
	ctx: Context,
): Promise<string> {
	const { durable } = open;
	const { owner, id } = await durable.commit(async (tx) => {
		const owner = await tx.createTask(StepOwner, null, {
			ownership: { kind: "conversation" },
			conversationId: ROOT_CONVERSATION_ID,
			background: true,
			abandonOnRestart: true,
		});
		const { id } = await tx.createConversation({ ownership: { kind: "task", taskId: owner } });
		// A child inherits its owner's agent, not its history. Replace the agent's choices
		// in the creating commit, before submitting any input. No session hooks or tools.
		await configure(tx, id, {
			extensions: [],
			tools: [],
			modelTools: [],
			model: { provider: model.provider, modelId: model.model },
			thinkingLevel: model.thinking,
			instructions: input.node.system ?? null,
			cwd: null,
			compaction: { enabled: false },
			maxTurns: 1,
		});
		return { owner, id };
	}, prep);
	try {
		const conversation = await durable.conversation(id, prep);
		if (!conversation || id === ROOT_CONVERSATION_ID) throw new StepFailure("isolation");
		await verifyAgent(open, conversation, model, prep);
		opened(conversationKey(id));
		return await answer(conversation, owner, input, images, ctx);
	} catch (error) {
		// A lost submission receipt may still have placed the input. Abort only this subtree.
		await durable.abortTask(owner, BACKGROUND_CONTEXT).catch(() => {});
		throw error;
	}
}

async function verifyAgent(
	open: OpenHarness,
	conversation: Conversation,
	model: ModelChoice,
	ctx: Context,
): Promise<void> {
	const agent = await conversation.agent(ctx);
	if (
		open.closing ||
		open.objects?.agent.main.value === conversationKey(conversation.id) ||
		agent.extensions.length !== 0 ||
		agent.tools.length !== 0 ||
		agent.callable.length !== 0 ||
		agent.deferred.length !== 0
	) {
		throw new StepFailure("isolation");
	}
	if (
		agent.model?.provider !== model.provider ||
		agent.model.modelId !== model.model ||
		agent.thinkingLevel !== model.thinking
	)
		throw new StepFailure("modelUnavailable");
}

async function answer(
	conversation: Conversation,
	owner: TaskId,
	input: Invocation,
	images: readonly ImageContent[],
	ctx: Context,
): Promise<string> {
	ctx.abortSignal?.throwIfAborted();
	const submission = await conversation.submit(
		{
			type: "input",
			content: [{ type: "text", text: input.text }, ...images],
			requestId: uuidv7(),
			notify: { taskId: owner, key: "answer" },
			whenBusy: "reject",
		},
		ctx,
	);
	const outcome = await submission.wait(ctx);
	if (outcome.status === "unanswered") {
		if (outcome.reason === "aborted") throw new StepFailure("stopped");
		if (outcome.reason === "no_model") throw new StepFailure("modelUnavailable");
		throw new StepFailure("noAnswer");
	}
	const { items } = await conversation.entries(
		{ minEntryId: outcome.answer, maxEntryId: outcome.answer },
		1,
		undefined,
		ctx,
	);
	const message = items[0]?.model?.[0];
	if (message?.role !== "assistant" || message.stopReason !== "stop") throw new StepFailure("noAnswer");
	const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
	if (text.length > MAX_RESULT) throw new StepFailure("tooLong");
	if (text.trim().length === 0) throw new StepFailure("noAnswer");
	return text;
}

function imageContent(image: Image): ImageContent {
	try {
		validateImage(image);
	} catch {
		throw new StepFailure("invalidImage");
	}
	return { type: "image", mimeType: image.mimeType, data: image.data };
}
