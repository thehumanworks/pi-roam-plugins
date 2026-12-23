import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import * as fc from "fast-check";
import { addKinds, changeStep, connect, imported, insert, move, newStep, remove } from "../commands.ts";
import { chain, example } from "../examples.ts";
import { execute, parseResult, prepare } from "../execute.ts";
import { automationIssue, byteLength, parents, runIssue, structuralIssue, trigger } from "../graph.ts";
import { pending, transition } from "../run.ts";
import { type Binding, type Graph, type Input, type Invocation, MAX_GRAPH_BYTES, MAX_TEXT } from "../schema.ts";

/** Use the actual executor and reducer, with an in-process text adapter instead of a paid model. */
async function runGraph(
	graph: Graph,
	event: string,
	bindings: Binding[] = [],
	respond?: (input: Invocation) => string,
) {
	const steps = prepare(graph, bindings);
	const mode = trigger(graph)?.mode;
	assert.ok(mode);
	let clock = 1;
	let run = pending(steps, "test-run", 1, mode, epochOf(clock++));
	await execute({
		graph,
		steps,
		bindings,
		event,
		async update(event) {
			const next = transition(run, event, epochOf(clock++));
			assert.notEqual(next, run, `${event.kind} was not accepted by the run reducer`);
			run = next;
			return true;
		},
		async ask(input) {
			assert.ok(respond, "this graph must not ask a model");
			return respond(input);
		},
	});
	assert.equal(run.state, "succeeded");
	return run.steps;
}

const output = { kind: "output", id: "result", label: "Result", format: "text" } as const;
const manual = { kind: "trigger", id: "start", label: "Start", mode: "manual" } as const;
const supplement: Input = { kind: "input", id: "notes", label: "Notes", type: "text", text: "Use informal Spanish." };

function chatExample(mode: "chat" | "webhook" | "schedule") {
	const base = example("chat");
	const start = trigger(base);
	assert.ok(start);
	return changeStep(base, { ...start, mode, ...(mode === "schedule" ? { everyMinutes: 5 } : {}) });
}

describe("graph edits and execution", () => {
	for (const mode of ["chat", "webhook", "schedule"] as const) {
		it(`passes the ${mode} event and supplemental text to the same agent`, async () => {
			const graph = insert(chatExample(mode), supplement);
			if (mode !== "chat") assert.equal(automationIssue(graph), null);
			assert.deepEqual(parents(graph, "translate"), ["notes", "start"]);
			const event = `Original ${mode} event`;
			const steps = await runGraph(graph, event, [], ({ node, text, images }) => {
				assert.equal(node.id, "translate");
				assert.deepEqual(images, []);
				assert.equal(text, `${node.prompt}\n\n[notes]\n${supplement.text}\n\n[start]\n${event}`);
				return text;
			});
			assert.deepEqual(
				steps.map(({ id }) => id),
				["start", "notes", "translate", "result"],
			);
			assert.match(steps.at(-1)?.result ?? "", new RegExp(`\\[start\\]\\n${event}$`));
			assert.ok(steps.slice(0, -1).every((step) => step.result === undefined));
		});

		it(`keeps the direct ${mode} event-to-output wire even when the new input cannot join it`, async () => {
			const start = trigger(chatExample(mode));
			assert.ok(start);
			const graph = insert(chain([start, output]), supplement);
			assert.deepEqual(parents(graph, output.id), [start.id]);
			assert.equal(structuralIssue(graph), null);
			assert.match(runIssue(graph) ?? "", /Connect Notes to the next step/);
			const steps = await runGraph(remove(graph, supplement.id), "original event");
			assert.equal(steps.at(-1)?.result, "original event");
		});
	}

	const first = { kind: "agent", id: "agent-a", label: "Agent A", prompt: "First prompt." } as const;
	const second = { kind: "agent", id: "agent-b", label: "Agent B", prompt: "Second prompt." } as const;
	const originalEvent = "Original event";
	const firstResult = "Result from agent A";
	const layouts: { label: string; graph: Graph; secondInput: string }[] = [
		{
			label: "two-agent chain",
			graph: chain([manual, first, second, output]),
			secondInput: `[${first.id}]\n${firstResult}\n\n[${supplement.id}]\n${supplement.text}`,
		},
		{
			label: "two-agent branch",
			graph: {
				version: 1,
				nodes: [{ ...manual, mode: "chat" }, first, second, { ...output, id: "result-a" }, output],
				edges: [
					{ from: manual.id, to: second.id },
					{ from: manual.id, to: first.id },
					{ from: first.id, to: "result-a" },
					{ from: second.id, to: output.id },
				],
			},
			secondInput: `[${supplement.id}]\n${supplement.text}\n\n[${manual.id}]\n${originalEvent}`,
		},
	];
	for (const { label, graph: base, secondInput } of layouts) {
		it(`adds an input from Agent B's + only to Agent B in a ${label}`, async () => {
			const graph = insert(base, supplement, second.id);
			assert.deepEqual(graph.edges, [
				...base.edges,
				{ from: manual.id, to: supplement.id },
				{ from: supplement.id, to: second.id },
			]);
			const steps = await runGraph(graph, originalEvent, [], ({ node, text }) => {
				if (node.id === first.id) {
					assert.equal(text, `${first.prompt}\n\n[${manual.id}]\n${originalEvent}`);
					return firstResult;
				}
				assert.equal(node.id, second.id);
				assert.equal(text, `${second.prompt}\n\n${secondInput}`);
				return "Result from agent B";
			});
			assert.equal(steps.find(({ id }) => id === output.id)?.result, "Result from agent B");
		});

		it(`leaves an input unconnected without a precise agent selection in a ${label}`, () => {
			for (const selected of [undefined, "missing", manual.id, output.id]) {
				const graph = insert(base, supplement, selected);
				assert.deepEqual(graph.nodes, [...base.nodes, supplement]);
				assert.deepEqual(graph.edges, base.edges);
				assert.equal(structuralIssue(graph), null);
				assert.match(runIssue(graph) ?? "", /Connect an input to Notes/);
			}
		});
	}

	it("offers only an agent after an image and never redirects an invalid choice to another step", () => {
		const photo: Input = { kind: "input", id: "photo", label: "Photo", type: "image" };
		const graph = insert(example("brief"), photo, "writer");
		assert.equal(runIssue(graph), null);
		assert.deepEqual(addKinds(photo), ["agent"]);
		for (const after of [photo.id, "missing", output.id]) {
			const extra = newStep(graph, "output");
			const draft = insert(graph, extra, after);
			assert.deepEqual(draft.edges, graph.edges);
			assert.deepEqual(parents(draft, extra.id), []);
			assert.match(runIssue(draft) ?? "", /Connect an input to Result/);
		}
		const branch = insert(graph, first, photo.id);
		assert.deepEqual(parents(branch, first.id), [photo.id]);
		assert.deepEqual(parents(branch, "writer"), ["notes", photo.id]);
	});

	it("inserts a toolbar agent before the selected output only, leaving its sibling unchanged", async () => {
		const other = { ...output, id: "other" };
		const graph = chain([manual, supplement, output]);
		graph.nodes.push(other);
		graph.edges.push({ from: supplement.id, to: other.id });
		assert.deepEqual(addKinds(output), ["agent"]);
		const edited = insert(graph, first, output.id);
		assert.deepEqual(parents(edited, first.id), [supplement.id]);
		assert.deepEqual(parents(edited, output.id), [first.id]);
		assert.deepEqual(parents(edited, other.id), [supplement.id]);
		const results = await runGraph(edited, "", [], () => firstResult);
		assert.equal(results.find((s) => s.id === output.id)?.result, firstResult);
		assert.equal(results.find((s) => s.id === other.id)?.result, supplement.text);
	});

	it("keeps automatic placement when no source is selected", () => {
		const graph = example("basic");
		assert.deepEqual(addKinds(), ["input", "agent", "output"]);
		const edited = insert(graph, first);
		assert.deepEqual(parents(edited, first.id), ["input"]);
		assert.deepEqual(parents(edited, output.id), [first.id]);
		assert.equal(runIssue(edited), null);
	});

	it("still inserts an input into a simple manual path and reconnects it on removal", async () => {
		const original = chain([manual, output]);
		const graph = move(insert(original, supplement), [{ id: supplement.id, x: 1.25, y: -2.75 }]);
		assert.deepEqual(graph.nodes.find(({ id }) => id === supplement.id)?.position, { x: 1, y: -3 });
		assert.deepEqual(parents(graph, output.id), [supplement.id]);
		assert.equal((await runGraph(graph, "")).at(-1)?.result, supplement.text);
		assert.deepEqual(remove(graph, supplement.id), original);
		assert.deepEqual(remove(graph, manual.id), graph);
	});

	it("rejects a cycle, a dangling edge, and ambiguous output parents before execution", () => {
		const base = example("chat");
		const agent = newStep(base, "agent");
		assert.equal(agent.kind, "agent");
		const longer = insert(base, { ...agent, prompt: "Process the translation." }, "translate");
		assert.equal(runIssue(longer), null);
		assert.throws(() => prepare(connect(longer, { from: agent.id, to: "translate" }), []), /create a loop/);
		assert.throws(() => prepare(connect(base, { from: "absent", to: "translate" }), []), /missing step/);
		assert.throws(
			() => prepare(connect(base, { from: manual.id, to: output.id }), []),
			/Disconnect the current input/,
		);
	});
});

describe("JSON output", () => {
	it("records a JSON string as quoted display text and a false value as JSON text", async () => {
		const graph = example("extract");
		const report = await runGraph(graph, "", [], () => '{"actions":"write notes"}');
		assert.equal(report.at(-1)?.format, "json");
		assert.equal(report.at(-1)?.result, '"write notes"');
		assert.equal((await runGraph(graph, "", [], () => '{"actions":false}')).at(-1)?.result, "false");
		await assert.rejects(
			runGraph(graph, "", [], () => '{"actions":9007199254740993}'),
			/safe integer range/,
		);
	});

	it("resolves RFC 6901 pointers for escaped, empty, array, and own-only keys", () => {
		const text = '{"a/b":{"~x":[false,0,null,""]},"":true,"~1":"tilde","__proto__":{"own":1}}';
		for (const [pointer, expected] of [
			["/a~1b/~0x/0", "false"],
			["/a~1b/~0x/1", "0"],
			["/a~1b/~0x/2", "null"],
			["/a~1b/~0x/3", '""'],
			["/", "true"],
			["/~01", '"tilde"'],
			["/__proto__/own", "1"],
		] as const)
			assert.equal(parseResult(text, pointer), expected, pointer);
		assert.equal(parseResult(' [false, "text"] '), '[false,"text"]');
		assert.equal(parseResult("null"), "null");
		for (const pointer of ["/toString", "/a~1b/~0x/04", "/a~1b/~0x/-", "/a~1b/~0x/4", "/a~1b/~0x/2/next"])
			assert.throws(() => parseResult(text, pointer), /No value at that JSON Pointer/);
		for (const pointer of ["no slash", "/~", "/~2", "#/a~1b"])
			assert.throws(() => parseResult(text, pointer), /Use a JSON Pointer/);
	});

	it("rejects hostile shapes without recursion and refuses unsafe numbers anywhere in the JSON", () => {
		assert.throws(() => parseResult('```json\n{"id":1}\n```'), /Invalid JSON/);
		assert.throws(() => parseResult('{"id":9007199254740993}', "/id"), /safe integer range/);
		assert.throws(() => parseResult('{"id":-9007199254740993}', "/id"), /safe integer range/);
		assert.throws(() => parseResult('{"ok":true,"id":9007199254740993}', "/ok"), /safe integer range/);
		assert.throws(() => parseResult('[{"id":-1e309}]', "/0/id"), /must be finite/);
		assert.equal(parseResult('{"id":9007199254740991}', "/id"), "9007199254740991");
		assert.equal(parseResult('{"id":"9007199254740993"}', "/id"), '"9007199254740993"');
		const nested = (levels: number) => `${"[".repeat(levels)}0${"]".repeat(levels)}`;
		assert.equal(parseResult(nested(64)), nested(64));
		assert.throws(() => parseResult(nested(65)), /nest at most 64/);
		assert.throws(() => parseResult(nested(10_000)), /nest at most 64/);
	});

	it("round-trips generated escaped keys and refuses generated out-of-range integers", () => {
		const scalar = fc.oneof(fc.boolean(), fc.constant(null), fc.integer(), fc.string());
		fc.assert(
			fc.property(fc.string(), scalar, (key, value) => {
				const text = JSON.stringify({ [key]: [value] });
				const escaped = key.replaceAll("~", "~0").replaceAll("/", "~1");
				assert.equal(parseResult(text, `/${escaped}/0`), JSON.stringify(value));
			}),
			{ seed: 28163, numRuns: 120 },
		);
		fc.assert(
			fc.property(
				fc.bigInt({ min: BigInt(Number.MAX_SAFE_INTEGER) + 1n, max: 10n ** 80n }),
				fc.boolean(),
				(id, negative) => {
					assert.throws(() => parseResult(`{"id":${negative ? -id : id}}`, "/id"), /safe integer range/);
				},
			),
			{ seed: 8279, numRuns: 120 },
		);
	});
});

describe("file boundaries", () => {
	it("imports only valid workflow JSON within the UTF-8 file and graph limits", () => {
		const graph = example("basic");
		const plain = JSON.stringify(graph);
		assert.deepEqual(imported(plain), graph);
		assert.deepEqual(imported(JSON.stringify({ graph })), graph);
		assert.deepEqual(imported(" ".repeat(MAX_GRAPH_BYTES * 2 - byteLength(plain)) + plain), graph);
		assert.throws(
			() => imported(" ".repeat(MAX_GRAPH_BYTES * 2 - byteLength(plain) + 1) + plain),
			/smaller workflow file/,
		);
		assert.throws(() => imported("not JSON"), /not valid JSON/);
		assert.throws(() => imported(JSON.stringify({ ...graph, version: 2 })), /Invalid workflow/);
		const huge = JSON.stringify({
			...graph,
			nodes: [
				...graph.nodes,
				...["largeA", "largeB", "largeC"].map((id) => ({ ...supplement, id, text: "é".repeat(25_000) })),
			],
		});
		assert.ok(huge.length < MAX_GRAPH_BYTES && byteLength(huge) > MAX_GRAPH_BYTES);
		assert.throws(() => imported(huge), /workflow exceeds 128 KiB/);
	});

	it("accepts UTF-8 file text at the limit and rejects oversize, binary, duplicate and mismatched bindings", async () => {
		const file: Input = { id: "notes", kind: "input", type: "file", label: "File" };
		const graph = chain([manual, file, output]);
		const binding = { id: file.id, type: "file", name: "notes.txt", text: "é".repeat(MAX_TEXT / 2) } as const;
		assert.equal((await runGraph(graph, "", [binding])).at(-1)?.result, binding.text);
		await assert.rejects(runGraph(graph, "", [{ ...binding, text: `${binding.text}x` }]), /32 KiB/);
		assert.throws(() => prepare(graph, [{ ...binding, text: "bad\ud800" }]), /UTF-8/);
		assert.throws(() => prepare(graph, [{ ...binding, text: "one\0two" }]), /UTF-8 text file/);
		assert.throws(() => prepare(graph, [binding, binding]), /only once/);
		assert.throws(() => prepare(graph, [{ id: file.id, type: "text", text: "no" }]), /wrong type/);
		assert.throws(() => prepare(graph, []), /Supply an input for File/);
	});

	it("sends a complete image with the original message but refuses a header-only attachment", async () => {
		const graph = insert(example("chat"), { kind: "input", id: "photo", label: "Photo", type: "image" });
		const binding = {
			id: "photo",
			type: "image",
			image: {
				mimeType: "image/png",
				data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
			},
		} as const;
		assert.throws(
			() => prepare(graph, [{ ...binding, image: { ...binding.image, data: "iVBORw0KGgo=" } }]),
			/complete PNG/,
		);
		const steps = await runGraph(graph, "Describe this", [binding], ({ text, images }) => {
			assert.match(text, /\[start\]\nDescribe this$/);
			assert.deepEqual(images, [binding.image]);
			return "One pixel";
		});
		assert.equal(steps.find(({ id }) => id === "photo")?.result, undefined);
		assert.equal(steps.at(-1)?.result, "One pixel");
	});
});
