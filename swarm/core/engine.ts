import type * as Durable from "@earendil-works/pi-durable";
import { brief, normalize, readyWorkers, validateLimits } from "./graph.ts";
import type { Context, Engine, Host, Limits, Note, Plan, Receipt, Report } from "./types.ts";

// Roam must supply its worker's own Durable instance. The CLI supplies the npm dependency.
type Api = Pick<
	typeof Durable,
	| "defineDoc"
	| "defineTask"
	| "defineSignal"
	| "defineExtension"
	| "configure"
	| "SubmissionSettled"
	| "AssistantEntry"
>;
type Job = Receipt & { taskId?: Durable.TaskId };
type Run = {
	id: string;
	coordinator: Durable.TaskId;
	parent: Durable.ConversationId;
	key: string;
	plan: Plan;
	policy?: Durable.JsonObject;
	turns?: number;
	status: Report["status"];
	workers: Job[];
	notes: (Note & { key: string })[];
};
type State = { limits: Limits; runs: Run[]; capacity?: Durable.TaskId };
type WorkerInput = { runId: string; name: string; prompt: string };
type Phase = { phase: "create" } | { phase: "submit"; conversation: Durable.ConversationId } | { phase: "collect" };

function findRun(state: State | undefined, id: string) {
	const run = state?.runs.find((r) => r.id === id);
	if (!run) throw new Error(`Unknown swarm run: ${id}`);
	return run;
}
function notes(run: Run) {
	return run.notes.map(({ author, text }) => ({ author, text }));
}
function report(run: Run): Report {
	return {
		id: run.id,
		goal: run.plan.goal,
		status: run.status,
		notes: notes(run),
		workers: run.workers.map(({ taskId: _, ...receipt }) => receipt),
	};
}

// All coordinators count the same committed reservations. Reap terminal receipts
// before creating tasks (Durable prevents table reads after writes). A coordinator
// awaiting another run's slot can thus make progress even if it wakes first.
async function reconcile(tx: Durable.Tx, state: State) {
	const busy: Durable.TaskId[] = [];
	for (const run of state.runs) {
		if (run.status !== "running") continue;
		const owner = await tx.task(run.coordinator);
		const lost = !owner || owner.state.status === "terminal";
		for (const job of run.workers) {
			if (job.status === "running" && job.taskId) {
				const task = await tx.task(job.taskId);
				if (task && task.state.status !== "terminal") {
					busy.push(job.taskId);
					continue;
				}
				const outcome = task?.state.outcome;
				if (outcome?.status === "completed" && typeof outcome.result === "string") {
					job.status = "succeeded";
					job.answer = outcome.result;
				} else if (outcome?.status === "aborted") {
					job.status = "cancelled";
				} else {
					job.status = "failed";
					job.error = outcome?.error?.message ?? outcome?.reason ?? "Worker stopped before answering";
				}
			}
			if (lost && job.status === "queued") {
				job.status = "failed";
				job.error = "Coordinator ended unexpectedly";
			}
		}
		if (lost) run.status = "failed";
	}
	return busy;
}

export function createEngine(d: Api, host: Host = {}): Engine {
	const Swarms = d.defineDoc<State>({
		kind: "nothumanwork.swarm.runs",
		scope: "session",
		version: 1,
		initial: () => ({ limits: {}, runs: [] }),
		checkpointWhen: (_state, _ops, info) => info.deltasSinceBase >= 100,
	});
	// A Durable join can wait on tasks or on signals, not both. One shared
	// sleeper turns a parallel-limit edit into a receipt for all blocked joins.
	const Change = d.defineSignal({ name: "nothumanwork.swarm.change", version: 1, schema: { type: "boolean" } });
	const Capacity = d.defineTask<null, { phase: "sleep" | "release" }, null>({
		name: "nothumanwork.swarm.capacity",
		version: 1,
		initial: () => ({ phase: "sleep" }),
		phases: {
			sleep: (_, runtime, ctx) =>
				runtime.commit(
					() => ({ status: "sleeping", checkpoint: { phase: "release" }, signals: [Change.key("parallel")] }),
					ctx,
				),
			release: (_, runtime, ctx) =>
				runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx),
		},
		abort: (_, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});
	async function release(tx: Durable.Tx, state: State) {
		if (!state.capacity) return;
		await tx.signal(state.capacity, Change, "parallel", true);
		delete state.capacity;
	}
	const Worker = d.defineTask<WorkerInput, Phase, string>({
		name: "nothumanwork.swarm.worker",
		version: 1,
		initial: () => ({ phase: "create" }),
		phases: {
			create: (task, runtime, ctx) =>
				runtime.commit(async (tx) => {
					const run = findRun(await tx.doc(Swarms), task.input.runId);
					const job = run.workers.find((w) => w.taskId === task.id);
					if (!job) throw new Error("Missing worker reservation");
					const child = await tx.createConversation({ ownership: { kind: "task", taskId: task.id } });
					job.conversation = child.id;
					return { status: "running", checkpoint: { phase: "submit", conversation: child.id } };
				}, ctx),
			submit: async (task, runtime, ctx) => {
				const { name, runId, prompt } = task.input;
				const { conversation } = task.state.checkpoint;
				const run = findRun(await runtime.snapshot(Swarms, ctx), runId);
				await host.prepare?.({ conversation, name, runId, shared: !!run.plan.shared, policy: run.policy }, ctx);
				const child = await runtime.conversation(conversation, ctx);
				if (!child) throw new Error("Worker conversation unavailable");
				const input = host.input?.(run.parent, prompt) ?? { type: "input" as const, content: prompt };
				await runtime.commit(async (tx) => {
					if (run.turns !== undefined) await d.configure(tx, conversation, { maxTurns: run.turns });
					await child.admit(tx, {
						...input,
						requestId: `swarm-${task.id}`,
						notify: { taskId: task.id, key: "answer" },
					});
					return {
						status: "sleeping",
						checkpoint: { phase: "collect" },
						signals: [d.SubmissionSettled.key("answer")],
					};
				}, ctx);
			},
			collect: async (_task, runtime, ctx) => {
				const signal = await runtime.readSignal(d.SubmissionSettled, "answer", ctx);
				if (signal?.kind !== "value" || signal.value.type !== "input") throw new Error("Missing worker submission");
				const settled = signal.value;
				await runtime.commit(async (tx) => {
					if (settled.status !== "done")
						return { status: "terminal", outcome: { status: "failed", error: { message: settled.reason } } };
					const answer = (await tx.entry(d.AssistantEntry, settled.answer))?.model?.[0];
					if (answer?.role === "assistant" && answer.stopReason === "length")
						return {
							status: "terminal",
							outcome: { status: "failed", error: { message: "Worker answer truncated (length)" } },
						};
					const text =
						answer?.role === "assistant"
							? answer.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("")
							: "";
					if (!text.trim())
						return {
							status: "terminal",
							outcome: { status: "failed", error: { message: "Worker returned no text" } },
						};
					return { status: "terminal", outcome: { status: "completed", result: text } };
				}, ctx);
			},
		},
		abort: (_task, runtime, ctx) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});
	const Coordinator = d.defineTask<null, { phase: "dispatch" }, null>({
		name: "nothumanwork.swarm.coordinator",
		version: 1,
		initial: () => ({ phase: "dispatch" }),
		phases: {
			dispatch: (task, runtime, ctx) =>
				runtime.commit(async (tx) => {
					const state = await tx.doc(Swarms);
					const run = findRun(state, String(task.id));
					const busy = await reconcile(tx, state);
					const jobs = new Map(run.workers.map((w) => [w.name, w]));
					const ready = readyWorkers(run.plan, run.workers);
					const limited =
						state.limits.parallel !== undefined &&
						ready.length + busy.length > state.limits.parallel &&
						ready.length > 0;
					if (limited && !state.capacity) {
						state.capacity = await tx.createTask(Capacity, null, {
							ownership: { kind: "conversation" },
							conversationId: run.parent,
							background: true,
						});
					}
					for (const assignment of ready) {
						if (state.limits.parallel !== undefined && busy.length >= state.limits.parallel) break;
						const job = jobs.get(assignment.name)!;
						job.taskId = await tx.createTask(
							Worker,
							{
								runId: run.id,
								name: job.name,
								prompt: brief(run.plan, assignment, jobs),
							},
							{ ownership: { kind: "task", taskId: task.id } },
						);
						job.status = "running";
						busy.push(job.taskId);
					}
					const own = run.workers.flatMap((w) => (w.status === "running" && w.taskId ? [w.taskId] : []));
					const pending = run.workers.some((w) => w.status === "queued");
					if (!pending && !own.length) {
						run.status = run.workers.every((w) => w.status === "succeeded") ? "succeeded" : "failed";
						if (!state.runs.some((r) => r.status === "running")) await release(tx, state);
						return { status: "terminal", outcome: { status: "completed", result: null } };
					}
					const on = limited && state.capacity ? [...busy, state.capacity] : own;
					if (!on.length) throw new Error("No runnable workers in unfinished plan");
					return { status: "waiting", checkpoint: { phase: "dispatch" }, on, policy: "any" };
				}, ctx),
		},
		abort: (task, runtime, ctx) =>
			runtime.commit(async (tx) => {
				const state = await tx.doc(Swarms);
				const run = findRun(state, String(task.id));
				// A worker may have finished before Stop won the coordinator's wakeup.
				await reconcile(tx, state);
				for (const job of run.workers) {
					if (job.status === "running" || job.status === "queued") job.status = "cancelled";
				}
				run.status = "cancelled";
				if (!state.runs.some((r) => r.status === "running")) await release(tx, state);
				return { status: "terminal", outcome: { status: "aborted" } };
			}, ctx),
	});

	async function get(h: Durable.Harness, id: string, ctx: Context) {
		return findRun(await h.snapshot(Swarms, ctx), id);
	}
	async function wait(h: Durable.Harness, id: string, ctx: Context) {
		const run = await get(h, id, ctx);
		if (run.status !== "running") return report(run);
		const { state } = await h.waitForTask(run.coordinator, ctx);
		if (state.outcome.status !== "completed" && state.outcome.status !== "aborted")
			await h.commit(async (tx) => {
				await reconcile(tx, await tx.doc(Swarms));
			}, ctx);
		return report(await get(h, id, ctx));
	}
	return {
		extension: d.defineExtension({ name: "nothumanwork.swarm.scheduler", tasks: [Worker, Coordinator, Capacity] }),
		async start(h, parent, key, input, ctx, policy) {
			if (!key.trim()) throw new Error("Missing request key");
			const plan = normalize(input);
			const id = await h.commit(async (tx) => {
				const state = await tx.doc(Swarms);
				const prior = state.runs.find((r) => r.parent === parent && r.key === key);
				if (prior) {
					if (JSON.stringify(prior.plan) !== JSON.stringify(plan))
						throw new Error("Request key already used for a different plan");
					return prior.id;
				}
				const { workers, turns } = state.limits;
				if (workers !== undefined && plan.workers.length > workers)
					throw new Error(`Swarm exceeds worker limit of ${workers}`);
				const coordinator = await tx.createTask(Coordinator, null, {
					ownership: { kind: "conversation" },
					conversationId: parent,
					background: true,
				});
				const id = String(coordinator);
				state.runs.push({
					id,
					coordinator,
					parent,
					key,
					plan,
					status: "running",
					notes: [],
					workers: plan.workers.map(({ name }) => ({ name, status: "queued" })),
					...(turns === undefined ? {} : { turns }),
					...(policy === undefined ? {} : { policy }),
				});
				return id;
			}, ctx);
			h.resume();
			return input.wait === false ? report(await get(h, id, ctx)) : wait(h, id, ctx);
		},
		async status(h, id, ctx) {
			const state = await h.snapshot(Swarms, ctx);
			return id === undefined ? (state?.runs ?? []).map(report) : [report(findRun(state, id))];
		},
		wait,
		async cancel(h, id, ctx) {
			const run = await get(h, id, ctx);
			if (run.status === "running") await h.abortTask(run.coordinator, ctx);
			return wait(h, id, ctx);
		},
		async limits(h, ctx, set) {
			if (set === undefined) return (await h.snapshot(Swarms, ctx))?.limits ?? {};
			const limits = validateLimits(set);
			await h.commit(async (tx) => {
				const state = await tx.doc(Swarms);
				if (limits.parallel !== state.limits.parallel) await release(tx, state);
				state.limits = limits;
			}, ctx);
			return limits;
		},
		async board(h, conversation, ctx, post) {
			return h.commit(async (tx) => {
				const state = await tx.doc(Swarms);
				const run = state.runs.find(
					(r) => r.status === "running" && r.plan.shared && r.workers.some((w) => w.conversation === conversation),
				);
				const job = run?.workers.find((w) => w.conversation === conversation);
				if (!run || !job || job.status !== "running")
					throw new Error("Only active workers in a shared swarm can access the board");
				if (post) {
					if (!post.text.trim() || !post.key.trim()) throw new Error("A note needs text and a request key");
					const prior = run.notes.find((n) => n.author === job.name && n.key === post.key);
					if (prior && prior.text !== post.text) throw new Error("Note key already used");
					if (!prior) run.notes.push({ author: job.name, text: post.text, key: post.key });
				}
				return notes(run);
			}, ctx);
		},
	};
}
