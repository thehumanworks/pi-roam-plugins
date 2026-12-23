import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { epochOf, NO_TIME } from "@earendil-works/pi-roam/v1";
import * as fc from "fast-check";
import type { Run } from "../contract.ts";
import { order, plan } from "../graph.ts";
import { type Change, pending, transition } from "../run.ts";
import type { Edge, Graph } from "../schema.ts";

function permutations(ids: readonly string[]): string[][] {
	return ids.length === 0
		? [[]]
		: ids.flatMap((id) => permutations(ids.filter((other) => other !== id)).map((tail) => [id, ...tail]));
}

describe("topological compiler", () => {
	it("matches the least valid permutation for all 4,096 four-node graphs", () => {
		const ids = ["A", "B", "C", "D"];
		const options = permutations(ids).map((permutation) => ({
			permutation,
			rank: new Map(permutation.map((id, i) => [id, i])),
		}));
		const arcs = ids.flatMap((from) => ids.filter((to) => from !== to).map((to) => ({ from, to })));
		let accepted = 0;
		let rejected = 0;
		for (let mask = 0; mask < 2 ** arcs.length; mask++) {
			const edges = arcs.filter((_, bit) => mask & (1 << bit));
			const expected = options.find(({ rank }) =>
				edges.every(({ from, to }) => (rank.get(from) ?? -1) < (rank.get(to) ?? -1)),
			);
			assert.deepEqual(order([...ids].reverse(), edges), expected?.permutation ?? null, `arc mask ${mask}`);
			if (expected) accepted++;
			else rejected++;
		}
		assert.deepEqual({ accepted, rejected }, { accepted: 543, rejected: 3553 });
	});

	it("orders larger generated DAGs by least ready ID, regardless of storage order", () => {
		const cases = fc.uniqueArray(fc.nat(999), { minLength: 5, maxLength: 30 }).chain((keys) => {
			const ids = keys.map((key) => `n${key}`);
			const arcs = ids.flatMap((from, i) => ids.slice(i + 1).map((to) => ({ from, to })));
			return fc.record({
				ids: fc.constant(ids),
				shuffled: fc.shuffledSubarray(ids, { minLength: ids.length, maxLength: ids.length }),
				edges: fc.subarray(arcs, { minLength: 1, maxLength: Math.min(63, arcs.length) }),
			});
		});
		fc.assert(
			fc.property(cases, ({ ids, shuffled, edges }) => {
				const actual = order(ids, edges);
				assert.ok(actual);
				assert.equal(actual.length, ids.length);
				const done = new Set<string>();
				for (const id of actual) {
					const ready = ids.filter(
						(candidate) =>
							!done.has(candidate) && edges.every(({ from, to }) => to !== candidate || done.has(from)),
					);
					assert.equal(id, ready.sort()[0]);
					done.add(id);
				}
				assert.deepEqual(order(shuffled, [...edges].reverse()), actual);
				const first = edges[0];
				assert.ok(first);
				assert.equal(order(shuffled, [...edges, { from: first.to, to: first.from }]), null);
				assert.equal(order(shuffled, [...edges, { from: first.from, to: first.from }]), null);
				assert.equal(order(shuffled, [...edges, { from: first.from, to: "absent" }]), null);
				assert.equal(order(shuffled, [...edges, { from: "absent", to: first.to }]), null);
			}),
			{ seed: 892431, numRuns: 250 },
		);
	});

	it("compiles the same fork/join plan after generated layout, label and storage changes", () => {
		fc.assert(
			fc.property(fc.uniqueArray(fc.nat(999), { minLength: 5, maxLength: 24 }), (keys) => {
				const ids = keys.map((key) => `branch-${key}`);
				const join = agent("a-join");
				const graph: Graph = {
					version: 1,
					nodes: [start, ...ids.map(agent), join, output],
					edges: [
						...ids.flatMap((id) => [
							{ from: start.id, to: id },
							{ from: id, to: join.id },
						]),
						{ from: join.id, to: output.id },
					],
				};
				const moved: Graph = {
					...graph,
					nodes: [...graph.nodes]
						.reverse()
						.map((node, i) => ({ ...node, label: `Renamed ${i}`, position: { x: -i, y: i } })),
					edges: [...graph.edges].reverse(),
				};
				const expected = [start.id, ...ids.sort(), join.id, output.id];
				assert.deepEqual(
					plan(graph).map(({ id }) => id),
					expected,
				);
				assert.deepEqual(
					plan(moved).map(({ id }) => id),
					expected,
				);
			}),
			{ seed: 791208, numRuns: 100 },
		);
	});
});

// An independent model of a serial run: a count of accepted finishes, one optional
// claim on the next slot, and one immutable closure. No production step reports are
// used to decide an action. Crash recovery is represented by the store's interrupt event.
type Outcome = "failed" | "cancelled" | "interrupted";
type Slot = "ready" | "claimed";
type Model = Readonly<{
	completed: number;
	slot: Slot;
	closed: "succeeded" | Outcome | null;
}>;
const closeAs = { fail: "failed", cancel: "cancelled", interrupt: "interrupted" } as const;

function advance(s: Model, event: Change, ids: readonly string[]): Model {
	if (s.closed !== null) return s;
	switch (event.kind) {
		case "start":
			return s.slot === "ready" && event.id === ids[s.completed] ? { ...s, slot: "claimed" } : s;
		case "finish": {
			if (s.slot !== "claimed" || event.id !== ids[s.completed]) return s;
			const completed = s.completed + 1;
			return { completed, slot: "ready", closed: completed === ids.length ? "succeeded" : null };
		}
		case "fail":
		case "cancel":
		case "interrupt":
			return { ...s, closed: closeAs[event.kind] };
	}
}

const CREATED = epochOf(10);
const START = epochOf(20);
const FINISH = epochOf(30);
const STOP = epochOf(40);
const FAILURE = "adapter failed";
const payload = (id: string) => JSON.stringify({ id, ok: false });

function assertTrace(run: Run, model: Model, ids: readonly string[], edges: readonly Edge[]) {
	assert.deepEqual([run.run, run.revision, run.source, run.startedAt], ["run-1", 7, "manual", CREATED]);
	assert.equal(run.state, model.closed ?? "running");
	assert.equal(run.finishedAt, model.closed === null ? NO_TIME : model.closed === "succeeded" ? FINISH : STOP);
	assert.deepEqual(
		run.steps.map(({ id }) => id),
		ids,
	);
	if (model.closed === "failed") assert.equal(run.error, FAILURE);
	else if (model.closed === "interrupted") assert.ok(run.error);
	else assert.equal(run.error, undefined);
	const successful = new Set<string>();
	for (const [index, step] of run.steps.entries()) {
		// The model clock rolls back to START for every claim. Only the first
		// claim can precede the watermark established by a successful finish.
		const claimedAt = index === 0 ? START : FINISH;
		if (index < model.completed) {
			assert.equal(step.state, "succeeded");
			assert.deepEqual(
				[step.startedAt, step.finishedAt, step.result, step.format],
				[claimedAt, FINISH, payload(step.id), "json"],
			);
		} else {
			const frontier = index === model.completed;
			const claimed = frontier && model.slot === "claimed";
			const stopped = model.closed !== null && model.closed !== "succeeded";
			const terminalStep = stopped && frontier && (claimed || model.closed === "failed");
			const state = terminalStep ? model.closed : stopped ? "skipped" : claimed ? "running" : "pending";
			assert.equal(step.state, state);
			assert.equal(step.startedAt, claimed ? claimedAt : terminalStep ? STOP : NO_TIME);
			assert.equal(step.finishedAt, terminalStep ? STOP : NO_TIME);
			assert.equal(step.result, undefined);
			assert.equal(step.format, undefined);
		}
		assert.equal(step.error, step.state === "failed" || step.state === "interrupted" ? run.error : undefined);
		if (step.state !== "pending" && step.state !== "skipped") {
			assert.ok(
				edges.every(({ from, to }) => to !== step.id || successful.has(from)),
				`${step.id} before parent`,
			);
		}
		if (step.state === "succeeded") successful.add(step.id);
	}
}

const start = { id: "z-start", kind: "trigger", label: "Start", mode: "manual" } as const;
const output = { id: "out", kind: "output", label: "Output", format: "text" } as const;
const agent = (id: string) => ({ id, kind: "agent", label: id, prompt: "Fixture", position: { x: 0, y: 0 } }) as const;
const cases: ReadonlyArray<{ label: string; graph: Graph; ids: string[] }> = [
	{
		label: "linear graph",
		graph: { version: 1, nodes: [output, start], edges: [{ from: start.id, to: output.id }] },
		ids: [start.id, output.id],
	},
	{
		label: "diamond with a join",
		graph: {
			version: 1,
			nodes: [output, agent("c-right"), start, agent("a-join"), agent("b-left")],
			edges: [
				{ from: start.id, to: "c-right" },
				{ from: start.id, to: "b-left" },
				{ from: "c-right", to: "a-join" },
				{ from: "b-left", to: "a-join" },
				{ from: "a-join", to: output.id },
			],
		},
		ids: [start.id, "b-left", "c-right", "a-join", output.id],
	},
];

describe("atomic run outcomes", () => {
	for (const { label, graph, ids } of cases) {
		it(`exhausts start, finish, failure, cancellation, interruption and late events: ${label}`, () => {
			const steps = plan(graph);
			assert.deepEqual(
				steps.map(({ id }) => id),
				ids,
			);
			const alphabet: Change[] = [
				{ kind: "fail", message: FAILURE },
				{ kind: "cancel" },
				{ kind: "interrupt" },
				...[...ids, "absent"].flatMap((id): Change[] => [
					{ kind: "start", id },
					{ kind: "finish", id, result: payload(id), format: "json" },
				]),
			];
			const initial: Model = { completed: 0, slot: "ready", closed: null };
			const first = pending(steps, "run-1", 7, "manual", CREATED);
			const seen = new Map([[JSON.stringify(initial), first]]);
			const queue = [{ model: initial, run: first, path: "created" }];
			let applied = 0;
			let late = 0;
			const outcomes = { succeeded: 0, failed: 0, cancelled: 0, interrupted: 0 };
			// For this bounded alphabet and fixed clock, matching a previously visited
			// model state must reproduce the entire real trace, not just its phase.
			for (const { model, run, path } of queue) {
				try {
					assertTrace(run, model, ids, graph.edges);
				} catch (cause) {
					throw new Error(`Unexpected trace after ${path}`, { cause });
				}
				if (model.closed) outcomes[model.closed]++;
				for (const step of run.steps) Object.freeze(step);
				Object.freeze(run.steps);
				Object.freeze(run);
				for (const event of alphabet) {
					const next = advance(model, event, ids);
					const now = event.kind === "start" ? START : event.kind === "finish" ? FINISH : STOP;
					const actual = transition(run, event, now);
					const trace = `${path} → ${event.kind}${"id" in event ? `(${event.id})` : ""}`;
					if (next === model) assert.deepEqual(actual, run, trace);
					else applied++;
					if (model.closed) late++;
					const key = JSON.stringify(next);
					const prior = seen.get(key);
					if (prior) assert.deepEqual(actual, prior, trace);
					else {
						seen.set(key, actual);
						queue.push({ model: next, run: actual, path: trace });
					}
				}
			}
			// For every frontier: ready, claimed, and three closures from each.
			const n = ids.length;
			assert.equal(seen.size, 8 * n + 1);
			assert.equal(applied, 8 * n);
			assert.deepEqual(outcomes, { succeeded: 1, failed: 2 * n, cancelled: 2 * n, interrupted: 2 * n });
			assert.equal(late, (6 * n + 1) * (2 * n + 5));
		});
	}

	it("never timestamps start before run creation or settlement before the active claim", () => {
		const initial = pending([start], "single", 1, "manual", CREATED);
		const early = epochOf(1);
		const claimed = transition(initial, { kind: "start", id: start.id }, early);
		assert.equal(claimed.steps[0]?.startedAt, CREATED);
		const laterClaim = transition(initial, { kind: "start", id: start.id }, START);
		const settlements: Change[] = [
			{ kind: "finish", id: start.id },
			{ kind: "fail", message: FAILURE },
			{ kind: "cancel" },
			{ kind: "interrupt" },
		];
		for (const event of settlements) {
			const ended = transition(laterClaim, event, early);
			assert.equal(ended.finishedAt, START, event.kind);
			assert.equal(ended.steps[0]?.finishedAt, START, event.kind);
		}
	});

	it("clamps the next claim and every settlement to all prior finishes, including restored traces", () => {
		const middle = agent("middle");
		const early = epochOf(15);
		let run = pending([start, middle, output], "restore", 1, "manual", CREATED);
		for (const step of [start, middle]) {
			run = transition(run, { kind: "start", id: step.id }, START);
			run = transition(run, { kind: "finish", id: step.id }, FINISH);
		}
		// Older versions could store a later step with an earlier wall time.
		const restored = {
			...run,
			steps: run.steps.map((step) =>
				step.id === middle.id ? { ...step, startedAt: early, finishedAt: START } : step,
			),
		};
		const claimed = transition(restored, { kind: "start", id: output.id }, early);
		assert.equal(claimed.steps.at(-1)?.startedAt, FINISH);
		const completed = transition(claimed, { kind: "finish", id: output.id }, early);
		assert.equal(completed.state, "succeeded");
		assert.equal(completed.finishedAt, FINISH);
		assert.equal(completed.steps.at(-1)?.finishedAt, FINISH);
		for (const event of [{ kind: "fail", message: FAILURE }, { kind: "cancel" }, { kind: "interrupt" }] as const) {
			assert.equal(transition(restored, event, early).finishedAt, FINISH, event.kind);
		}
	});
});
