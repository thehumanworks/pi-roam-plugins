import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutGraph, STEP_HEIGHT, STEP_WIDTH } from "../layout.ts";
import type { Graph, Step } from "../schema.ts";

const trigger = { id: "trigger", label: "Manual run", kind: "trigger", mode: "manual" } as const;
const input = { id: "input", label: "Message", kind: "input", type: "text" } as const;
const agent = { id: "agent", label: "Summarize", kind: "agent", prompt: "Summarize the message." } as const;
const output = { id: "output", label: "Result", kind: "output", format: "text" } as const;

function graph(nodes: Step[], links: [string, string][]): Graph {
	return { version: 1, nodes, edges: links.map(([from, to]) => ({ from, to })) };
}

test("four steps share a row and fit in under 980 graph pixels", () => {
	const positions = layoutGraph(
		graph(
			[output, agent, input, trigger],
			[
				["agent", "output"],
				["trigger", "input"],
				["input", "agent"],
			],
		),
	);
	assert.deepEqual(
		["trigger", "input", "agent", "output"].map((id) => positions.get(id)),
		[
			{ x: 0, y: 0 },
			{ x: 248, y: 0 },
			{ x: 496, y: 0 },
			{ x: 744, y: 0 },
		],
	);
	assert.ok((positions.get("output")?.x ?? Infinity) + STEP_WIDTH < 980);
});

test("branch siblings are centered without overlaps; a join follows its deepest predecessor", () => {
	const sample = graph(
		[trigger, input, agent, output],
		[
			["trigger", "input"],
			["trigger", "agent"],
			["input", "agent"],
			["agent", "output"],
			["input", "output"],
		],
	);
	const intermediate = { ...agent, id: "other-agent" };
	sample.nodes.push(intermediate);
	sample.edges.push({ from: "input", to: intermediate.id }, { from: intermediate.id, to: "output" });
	const positions = layoutGraph(sample);
	assert.deepEqual(positions.get("agent"), { x: 496, y: -72 });
	assert.deepEqual(positions.get("other-agent"), { x: 496, y: 72 });
	assert.deepEqual(positions.get("output"), { x: 744, y: 0 });
	assert.ok(144 > STEP_HEIGHT);
	assert.deepEqual(
		positions,
		layoutGraph({ ...sample, nodes: sample.nodes.toReversed(), edges: sample.edges.toReversed() }),
	);
});

test("pinned positions win and inferred positions avoid the occupied card", () => {
	const fixed = { ...trigger, position: { x: 248, y: 0 } };
	const sample = graph(
		[fixed, input, agent],
		[
			["trigger", "input"],
			["input", "agent"],
		],
	);
	const before = structuredClone(sample);
	const positions = layoutGraph(sample);
	assert.deepEqual(positions.get("trigger"), fixed.position);
	assert.notStrictEqual(positions.get("trigger"), fixed.position);
	assert.deepEqual(positions.get("input"), { x: 248, y: 144 });
	assert.deepEqual(positions.get("agent"), { x: 496, y: 0 });
	assert.deepEqual(sample, before);
});

test("disconnected, cyclic and dangling draft edges still leave each step a distinct finite position", () => {
	const sample = graph(
		[output, input, agent, trigger],
		[
			["input", "agent"],
			["agent", "input"],
			["missing", "output"],
			["trigger", "missing"],
			["trigger", "trigger"],
		],
	);
	const positions = layoutGraph(sample);
	assert.equal(positions.size, sample.nodes.length);
	assert.equal(new Set([...positions.values()].map(({ x, y }) => `${x},${y}`)).size, sample.nodes.length);
	assert.ok([...positions.values()].every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)));
	assert.deepEqual(
		positions,
		layoutGraph({ ...sample, nodes: sample.nodes.toReversed(), edges: sample.edges.toReversed() }),
	);
});
