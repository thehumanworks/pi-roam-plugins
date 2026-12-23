// Visual edits are pure graph-to-graph commands shared by both views.
import { checkValue } from "@earendil-works/pi-roam/v1";
import { allowed, byteLength, order, providesPrompt, structuralIssue, trigger } from "./graph.ts";
import { type Agent, type Edge, Graph, MAX_GRAPH_BYTES, type Step } from "./schema.ts";

export function imported(text: string): Graph {
	if (byteLength(text) > MAX_GRAPH_BYTES * 2) throw new Error("Choose a smaller workflow file.");
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error("This file is not valid JSON.");
	}
	const value =
		data && typeof data === "object" && Object.hasOwn(data, "graph") ? (data as { graph: unknown }).graph : data;
	const issue = checkValue(Graph, value);
	if (issue) throw new Error(`Invalid workflow: ${issue}`);
	const graph = value as Graph;
	const reason = structuralIssue(graph);
	if (reason) throw new Error(reason);
	return graph;
}
export function stepsOf(graph: Graph): Step[] {
	const byId = new Map(graph.nodes.map((step) => [step.id, step]));
	const ids = order([...byId.keys()], graph.edges);
	return ids?.flatMap((id) => byId.get(id) ?? []) ?? graph.nodes;
}
/** Both views describe the live wire, never a copy of an upstream default. */
export function agentSummary(node: Agent, sources: Step[]): string {
	if (node.prompt.trim()) return node.prompt;
	if (!sources.some(providesPrompt)) return "Add instructions";
	const [first] = sources;
	return first && sources.length === 1 ? `Prompt: ${first.label}` : `Prompt: ${sources.length} sources`;
}

export type AddKind = "input" | "agent" | "output";
export function addKinds(from?: Step): readonly AddKind[] {
	if (from?.kind === "output" || (from?.kind === "input" && from.type === "image")) return ["agent"];
	return ["input", "agent", "output"];
}
export function newStep(graph: Graph, kind: AddKind): Step {
	let id: string = kind;
	for (let i = 2; graph.nodes.some((n) => n.id === id); i++) id = kind + i;
	switch (kind) {
		case "input":
			return { id, kind, label: "Text input", type: "text" };
		case "agent":
			return { id, kind, label: "Pi agent", prompt: "" };
		case "output":
			return { id, kind, label: "Result", format: "text" };
	}
}

export function unlink(graph: Graph, edge: Edge): Graph {
	return { ...graph, edges: graph.edges.filter((e) => e.from !== edge.from || e.to !== edge.to) };
}
export function connect(graph: Graph, edge: Edge): Graph {
	return { ...graph, edges: [...graph.edges, edge] };
}
export function changeStep(graph: Graph, step: Step): Graph {
	return { ...graph, nodes: graph.nodes.map((n) => (n.id === step.id ? step : n)) };
}

/** Insert into a simple path; never silently rewire an existing branch or join. */
export function insert(graph: Graph, step: Step, after?: string): Graph {
	const steps = stepsOf(graph);
	let result: Graph = { ...graph, nodes: [...graph.nodes, step] };
	const anchor = steps.find((n) => n.id === after);
	// A stale or incompatible selection must never fall back to a different branch.
	if (after !== undefined && (!anchor || step.kind === "trigger" || !addKinds(anchor).includes(step.kind)))
		return result;
	// The toolbar can target a terminal output. Insert the agent before it, even on a branch.
	if (anchor?.kind === "output") {
		const incoming = graph.edges.find((e) => e.to === anchor.id);
		if (incoming) result = connect(unlink(result, incoming), { from: incoming.from, to: step.id });
		return connect(result, { from: step.id, to: anchor.id });
	}
	const compatible = steps.filter((n) => allowed(n, step));
	const source =
		step.kind === "input"
			? trigger(graph)
			: (anchor ?? compatible.filter((n) => !graph.edges.some((e) => e.from === n.id)).at(-1) ?? compatible.at(-1));
	if (!source) return result;
	const agents = step.kind === "input" ? steps.filter((node) => node.kind === "agent") : [];
	const selected = agents.find((agent) => agent.id === after);
	// An input added from an agent's + supplies that agent. Without a precise
	// destination, leave a draft node rather than guessing among several agents.
	if (agents.length > 1 && !selected) return result;
	result = connect(result, { from: source.id, to: step.id });
	if (selected) return connect(result, { from: step.id, to: selected.id });
	const outgoing = graph.edges.filter((e) => e.from === source.id);
	const edge = outgoing[0];
	const target = steps.find((n) => n.id === edge?.to);
	// Inputs use their binding, not the trigger's value. Splicing one into an
	// event path would silently replace the chat message or automation event.
	const preservesEvent = step.kind === "input" && source.kind === "trigger" && source.mode !== "manual";
	if (
		edge &&
		target &&
		!preservesEvent &&
		outgoing.length === 1 &&
		allowed(step, target) &&
		graph.edges.filter((e) => e.to === target.id).length === 1
	) {
		return connect(unlink(result, edge), { from: step.id, to: target.id });
	}
	const [onlyAgent] = agents;
	if (onlyAgent) return connect(result, { from: step.id, to: onlyAgent.id });
	return result;
}

export function remove(graph: Graph, id: string): Graph {
	if (trigger(graph)?.id === id) return graph;
	const preceding = graph.edges.filter((e) => e.to === id),
		following = graph.edges.filter((e) => e.from === id);
	const result = {
		...graph,
		nodes: graph.nodes.filter((n) => n.id !== id),
		edges: graph.edges.filter((e) => e.from !== id && e.to !== id),
	};
	const from = preceding[0]?.from,
		to = following[0]?.to;
	if (preceding.length === 1 && following.length === 1 && from && to) {
		const joined = connect(result, { from, to });
		if (!structuralIssue(joined)) return joined;
	}
	return result;
}

export function arrange(graph: Graph): Graph {
	return { ...graph, nodes: graph.nodes.map(({ position: _position, ...rest }) => rest) };
}

export function move(graph: Graph, positions: readonly { id: string; x: number; y: number }[]): Graph {
	return {
		...graph,
		nodes: graph.nodes.map((n) => {
			const next = positions.find((p) => p.id === n.id);
			return next ? { ...n, position: { x: Math.round(next.x), y: Math.round(next.y) } } : n;
		}),
	};
}
