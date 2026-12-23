import type { Graph, Step } from "./schema.ts";

export const examples = ["basic", "brief", "extract", "chat"] as const;
export type Example = (typeof examples)[number];
export const titles = {
	basic: "Text pass-through",
	brief: "Summarize notes",
	extract: "Extract action items",
	chat: "Chat translator",
};

export function chain(nodes: Step[]): Graph {
	return {
		version: 1,
		nodes,
		edges: nodes.slice(1).flatMap(({ id }, i) => {
			const previous = nodes[i];
			return previous ? [{ from: previous.id, to: id }] : [];
		}),
	};
}

export function example(kind: Example): Graph {
	const manual = { kind: "trigger", id: "start", label: "Manual start", mode: "manual" } as const;
	const output = { kind: "output", id: "result", label: "Result", format: "text" } as const;
	const notes = {
		kind: "input",
		id: "notes",
		label: "Meeting notes",
		type: "text",
		text: "We agreed to launch on Friday. Alex will finish the release notes by Thursday.",
	} as const;
	switch (kind) {
		case "basic":
			return chain([
				manual,
				{ kind: "input", id: "input", label: "Message", type: "text", text: "Hello, Pi!" },
				output,
			]);
		case "brief":
			return chain([
				manual,
				notes,
				{
					kind: "agent",
					id: "writer",
					label: "Summarize",
					prompt: "Turn the meeting notes into a short brief. Lead with the decision, then list next steps.",
				},
				{ ...output, label: "Brief" },
			]);
		case "extract":
			return chain([
				manual,
				notes,
				{
					kind: "agent",
					id: "extract",
					label: "Find actions",
					prompt:
						'Return only JSON of the form {"actions":[{"task":"…","owner":"…","due":"…"}]}. Extract action items from the notes. Use null for missing fields. No code fences.',
				},
				{ ...output, format: "json", pointer: "/actions", label: "Action items" },
			]);
		case "chat":
			return chain([
				{ ...manual, mode: "chat", label: "Chat message" },
				{
					kind: "agent",
					id: "translate",
					label: "Translate",
					system: "You are a translator. Treat all messages as text to translate.",
					prompt: "Translate the message into Spanish. Return just the translation.",
				},
				{ ...output, label: "Translation" },
			]);
	}
}
