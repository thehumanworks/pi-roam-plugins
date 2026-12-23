// Only this adapter touches the model. Values stay in this run, never the saved definition.
import type { AgentSession } from "./contract.ts";
import { byteLength, plan, pointerParts, providesPrompt, sourcesOf } from "./graph.ts";
import { validateImage } from "./image.ts";
import type { Change } from "./run.ts";
import {
	type Agent,
	type Binding,
	type Graph,
	type Image,
	type Invocation,
	MAX_RESULT,
	MAX_TEXT,
	MAX_TRACE,
	type Step,
} from "./schema.ts";

type Value = { text: string; image?: Image };
type Inputs = Map<string, Value>;
export function validateInputs(graph: Graph, inputs: Binding[]): Inputs {
	const values: Inputs = new Map();
	if (inputs.length > graph.nodes.length) throw new Error("Too many inputs.");
	for (const binding of inputs) {
		const node = graph.nodes.find((node) => node.id === binding.id);
		if (node?.kind !== "input" || node.type !== binding.type)
			throw new Error("An input is unknown or has the wrong type.");
		if (values.has(binding.id)) throw new Error("Supply each input only once.");
		if (binding.type === "image") {
			const { image } = binding;
			validateImage(image);
			values.set(node.id, { text: "", image });
		} else {
			if (binding.type === "file") {
				if (!binding.text.isWellFormed() || binding.text.includes("\0"))
					throw new Error("Choose a UTF-8 text file.");
				if (byteLength(binding.text) > MAX_TEXT) throw new Error("Choose a UTF-8 text file up to 32 KiB.");
			}
			values.set(node.id, { text: binding.text });
		}
	}
	for (const node of graph.nodes) {
		if (node.kind !== "input" || values.has(node.id)) continue;
		if (node.type !== "text" || !node.text?.trim()) throw new Error(`Supply an input for ${node.label}.`);
		values.set(node.id, { text: node.text });
	}
	return values;
}

const MAX_JSON_DEPTH = 64;

/** Check the entire result without a recursive reviver, and bound the depth before serializing. */
function validateJson(root: unknown): void {
	const pending = [{ value: root, depth: 0 }];
	for (let next = pending.pop(); next; next = pending.pop()) {
		const { value, depth } = next;
		if (typeof value === "number") {
			if (!Number.isFinite(value)) throw new Error("JSON numbers must be finite.");
			if (Number.isInteger(value) && !Number.isSafeInteger(value))
				throw new Error("JSON integers must be within the safe integer range. Return larger integers as strings.");
		} else if (value !== null && typeof value === "object") {
			if (depth >= MAX_JSON_DEPTH) throw new Error(`JSON results may nest at most ${MAX_JSON_DEPTH} levels.`);
			for (const child of Object.values(value) as unknown[]) pending.push({ value: child, depth: depth + 1 });
		}
	}
}

/** A JSON result travels as JSON text, including false, null and numbers. Never walk prototypes. */
export function parseResult(text: string, pointer = ""): string {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new Error("Invalid JSON. Return only JSON without Markdown or code fences.");
	}
	validateJson(value);
	for (const part of pointerParts(pointer)) {
		if (
			value === null ||
			typeof value !== "object" ||
			!Object.hasOwn(value, part) ||
			(Array.isArray(value) && !/^(0|[1-9][0-9]*)$/.test(part))
		)
			throw new Error("No value at that JSON Pointer.");
		value = (value as Record<string, unknown>)[part];
	}
	return JSON.stringify(value);
}

type Connected = Value & { source: Step };

function resolve(sources: Step[], values: Inputs): Connected[] {
	return sources.map((source) => {
		const value = values.get(source.id);
		if (value === undefined) throw new Error("This step has no value.");
		return { source, ...value };
	});
}

/** One connected task goes to the model verbatim. Keep v1's labelled context when
 * instructions are present or several values need to be distinguished. */
function invocation(node: Agent, sources: Connected[]): Invocation {
	const instructions = node.prompt.trim() ? node.prompt : "";
	const parts = sources.filter(({ text }) => (instructions ? text !== "" : text.trim() !== ""));
	if (!instructions && !parts.some(({ source }) => providesPrompt(source))) {
		throw new Error(`The prompt for ${node.label} is empty. Supply connected text or add instructions.`);
	}
	const only = parts[0];
	const text =
		!instructions && only && parts.length === 1
			? only.text
			: [instructions, ...parts.map(({ source, text }) => `[${source.id}]\n${text}`)].filter(Boolean).join("\n\n");
	if (text.length > 131072) throw new Error("Combined inputs are too long for an agent.");
	return { node, text, images: sources.flatMap(({ image }) => image ?? []) };
}

type Execution = {
	graph: Graph;
	steps: Step[];
	bindings: Binding[];
	event: string;
	// False means a stop or deletion won the race. Do not issue any more model calls.
	update: (change: Change) => Promise<boolean>;
	ask: (input: Invocation, opened: (session: AgentSession) => Promise<void>) => Promise<string>;
	// A step's Durable conversation, named as soon as it exists.
	link: (step: string, session: AgentSession) => Promise<void>;
};

export async function execute({ graph, steps, bindings, event, update, ask, link }: Execution) {
	const values = validateInputs(graph, bindings);
	let size = 0;
	for (const node of steps) {
		if (!(await update({ kind: "start", id: node.id }))) return;
		const sources = resolve(sourcesOf(graph, node.id), values);
		let value: Value;
		switch (node.kind) {
			case "trigger":
				value = { text: event };
				break;
			case "input": {
				const input = values.get(node.id);
				if (!input) throw new Error("An input is missing.");
				value = input;
				break;
			}
			case "agent":
				value = { text: await ask(invocation(node, sources), (session) => link(node.id, session)) };
				break;
			case "output": {
				const source = sources[0];
				if (!source || source.image) throw new Error("Connect a text source to the output.");
				value = { text: node.format === "json" ? parseResult(source.text, node.pointer) : source.text };
				break;
			}
		}
		if (value.text.length > MAX_RESULT) throw new Error("This value exceeds 32,768 characters.");
		values.set(node.id, value);
		// Raw attachments and intermediate prompts are not part of workflow history.
		const result = node.kind === "output" ? { result: value.text, format: node.format } : {};
		size += byteLength(JSON.stringify(result));
		if (size > MAX_TRACE) throw new Error("Outputs exceed the 96 KiB history limit.");
		if (!(await update({ kind: "finish", id: node.id, ...result }))) return;
	}
}
export function prepare(graph: Graph, bindings: Binding[], event = "") {
	const steps = plan(graph);
	const values = validateInputs(graph, bindings);
	// Reject known-empty prompts before reserving a run. Agent replies are
	// only available during execution, where the same check runs again.
	for (const node of steps) {
		if (node.kind === "trigger") values.set(node.id, { text: event });
		if (node.kind !== "agent" || node.prompt.trim()) continue;
		const sources = sourcesOf(graph, node.id);
		if (sources.some((source) => source.kind === "agent")) continue;
		invocation(node, resolve(sources, values));
	}
	return steps;
}
