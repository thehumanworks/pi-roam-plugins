// Kahn's algorithm with an ID tie-breaker. Geometry, labels, selection and array order never affect the plan.
import {
	type Edge,
	type Graph,
	MAX_ATTACHMENTS,
	MAX_EDGES,
	MAX_GRAPH_BYTES,
	MAX_NODES,
	type Step,
	type Trigger,
} from "./schema.ts";

export function order(ids: readonly string[], edges: readonly Edge[]): string[] | null {
	const incoming = new Map(ids.map((id) => [id, 0]));
	const outgoing = new Map(ids.map((id) => [id, [] as string[]]));
	for (const { from, to } of edges) {
		const list = outgoing.get(from),
			degree = incoming.get(to);
		if (list === undefined || degree === undefined) return null;
		list.push(to);
		incoming.set(to, degree + 1);
	}
	const ready = ids.filter((id) => incoming.get(id) === 0);
	const sorted: string[] = [];
	while (ready.length) {
		const id = ready.sort().shift();
		if (id === undefined) break;
		sorted.push(id);
		for (const to of outgoing.get(id) ?? []) {
			const degree = (incoming.get(to) ?? 0) - 1;
			incoming.set(to, degree);
			if (degree === 0) ready.push(to);
		}
	}
	return sorted.length === ids.length ? sorted : null;
}
export function trigger(graph: Graph): Trigger | undefined {
	return graph.nodes.find((step) => step.kind === "trigger");
}
export function parents(graph: Graph, id: string): string[] {
	return graph.edges
		.filter((edge) => edge.to === id)
		.map((edge) => edge.from)
		.sort();
}

/** A connection references its source, not a copy of a default. Order by source ID, not position. */
export function sourcesOf(graph: Graph, id: string): Step[] {
	const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
	return parents(graph, id).flatMap((parent) => nodes.get(parent) ?? []);
}

/** A start signal, clock time or image may add context, but is not a task by itself. */
export function providesPrompt(source: Step): boolean {
	switch (source.kind) {
		case "input":
			return source.type !== "image";
		case "trigger":
			return source.mode === "chat" || source.mode === "webhook";
		case "agent":
			return true;
		case "output":
			return false;
	}
}

/** A direct message is required if it is an agent's only possible prompt. */
export function needsEventPrompt(graph: Graph): boolean {
	return graph.nodes.some((node) => {
		if (node.kind !== "agent" || node.prompt.trim()) return false;
		const tasks = sourcesOf(graph, node.id).filter(providesPrompt);
		return tasks.length === 1 && tasks[0]?.kind === "trigger";
	});
}

export function allowed(from: Step, to: Step): boolean {
	if (from.id === to.id || from.kind === "output" || to.kind === "trigger") return false;
	if (to.kind === "input") return from.kind === "trigger";
	return to.kind === "agent" || !(from.kind === "input" && from.type === "image");
}
export function byteLength(text: string): number {
	return new TextEncoder().encode(text).length;
}
export function pointerParts(pointer: string): string[] {
	if (pointer === "") return [];
	if (!pointer.startsWith("/") || /~(?![01])/.test(pointer))
		throw new Error("Use a JSON Pointer such as /items/0/name, or leave it empty.");
	return pointer
		.slice(1)
		.split("/")
		.map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/** A draft may contain unattached nodes. It may never contain ambiguous references or impossible wires. */
export function structuralIssue(graph: Graph): string | null {
	if (graph.nodes.length > MAX_NODES || graph.edges.length > MAX_EDGES)
		return "This workflow has too many steps or connections.";
	if (byteLength(JSON.stringify(graph)) > MAX_GRAPH_BYTES)
		return "This workflow exceeds 128 KiB. Shorten prompts or remove defaults.";
	const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
	if (nodes.size !== graph.nodes.length) return "Each step needs a unique ID.";
	if (graph.nodes.filter((step) => step.kind === "trigger").length !== 1) return "Include exactly one trigger.";
	const seen = new Set<string>(),
		inputs = new Set<string>();
	for (const step of graph.nodes) {
		if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(step.id))
			return "IDs must start with a letter and use only letters, numbers, dashes or underscores.";
		if (step.label.trim() === "") return "Give each step a name.";
		if (step.kind === "input" && step.type !== "text" && step.text !== undefined)
			return "Only text inputs can store a default.";
	}
	for (const { from, to } of graph.edges) {
		const source = nodes.get(from),
			target = nodes.get(to);
		if (!source || !target) return "A connection refers to a missing step.";
		if (!allowed(source, target)) return "These steps cannot connect in that direction. Send images to an agent.";
		if (seen.has(`${from}:${to}`)) return "These steps are already connected.";
		if (inputs.has(to) && target.kind !== "agent") return "Disconnect the current input before replacing it.";
		inputs.add(to);
		seen.add(`${from}:${to}`);
	}
	if (order([...nodes.keys()], graph.edges) === null) return "This connection would create a loop.";
	return null;
}

export function runIssue(graph: Graph): string | null {
	const issue = structuralIssue(graph);
	if (issue) return issue;
	const start = trigger(graph);
	if (start?.mode === "schedule" && start.everyMinutes === undefined) return "Set how often this workflow should run.";
	if (!graph.nodes.some((step) => step.kind === "output")) return "Add an output to see a result.";
	for (const node of graph.nodes) {
		const upstream = sourcesOf(graph, node.id);
		if (node.kind !== "trigger" && !upstream.length) return `Connect an input to ${node.label}.`;
		if (node.kind !== "output" && !graph.edges.some((edge) => edge.from === node.id))
			return `Connect ${node.label} to the next step.`;
		if (node.kind === "agent") {
			if (!node.prompt.trim() && !upstream.some(providesPrompt))
				return `Connect text or add instructions for ${node.label}.`;
			if (node.model && (!node.model.provider.trim() || !node.model.model.trim()))
				return `Choose a model for ${node.label}.`;
		}
		if (node.kind === "output" && node.format === "json") {
			try {
				pointerParts(node.pointer ?? "");
			} catch {
				return `Use a JSON Pointer such as /items/0/name for ${node.label}.`;
			}
		}
	}
	if (graph.nodes.filter((node) => node.kind === "input" && node.type === "image").length > MAX_ATTACHMENTS)
		return "Use at most four images.";
	return null;
}
export function automationIssue(graph: Graph): string | null {
	const start = trigger(graph);
	if (start?.mode !== "schedule" && start?.mode !== "webhook") return "Choose a schedule or webhook first.";
	return (
		runIssue(graph) ??
		(graph.nodes.some((node) => node.kind === "input" && (node.type !== "text" || !node.text?.trim()))
			? "Automatic runs require a default for every input. Connect the trigger directly to use the event."
			: null)
	);
}
export function plan(graph: Graph): Step[] {
	const issue = runIssue(graph);
	if (issue) throw new Error(issue);
	const nodes = new Map(graph.nodes.map((step) => [step.id, step]));
	return (order([...nodes.keys()], graph.edges) ?? []).map((id) => {
		const node = nodes.get(id);
		if (!node) throw new Error("Missing step.");
		return node;
	});
}
