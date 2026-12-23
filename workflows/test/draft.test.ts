import assert from "node:assert/strict";
import { it } from "node:test";
import { beginSave, type Drafts, dirty, finishSave, load, restore, revise } from "../draft.ts";
import { example } from "../examples.ts";

function withText(text: string) {
	const graph = example("basic");
	const input = graph.nodes.find((step) => step.kind === "input");
	assert.ok(input);
	input.text = text;
	return graph;
}
const original = { graph: withText("Original"), revision: 1 };
const field = "input:text";
const clean = load(undefined, original);
const edited = revise(revise(clean, withText("A"), field), withText("AB"), field);
const saved = { graph: edited.graph, revision: 2 };

it("undo to clean follows a later agent save without reviving stale redo history", () => {
	const undone = restore(edited, "undo");
	assert.equal(dirty(undone), false);
	assert.equal(load(undone, original), undone);
	assert.equal(restore(undone, "redo").graph, edited.graph);
	const remote = { graph: withText("From Pi"), revision: 2 };
	const adopted = load(undone, remote);
	assert.equal(adopted.graph, remote.graph);
	assert.equal(adopted.base.revision, 2);
	assert.equal(dirty(adopted), false);
	assert.equal(restore(adopted, "redo"), adopted);
	assert.equal(load(edited, remote), edited, "conflicting edits must remain available");
	assert.equal(dirty(load(edited, structuredClone(saved))), false, "matching remote edits are clean");
});

it("save keeps undo and redo across visits and starts a new typing group", () => {
	const pending = beginSave(edited);
	assert.equal(load(pending, saved), pending, "the live echo can arrive before the save reply");
	const result = finishSave({ one: pending }, "one", edited.graph, 2);
	const current = load(result.one, saved);
	assert.equal(dirty(current), false);
	const undone = restore(current, "undo");
	assert.equal(undone.graph, original.graph);
	assert.equal(undone.base.revision, 2);
	assert.equal(dirty(undone), true);
	assert.equal(dirty(restore(undone, "redo")), false);
	const next = revise(current, withText("ABC"), field);
	assert.equal(restore(next, "undo").graph, edited.graph);
	const fork = revise(undone, withText("Other"), field);
	assert.equal(restore(fork, "redo"), fork, "typing after undo clears redo");
});

it("a late save rebases newer edits without overwriting them or another workflow", () => {
	const latest = revise(beginSave(edited), withText("ABC"), field);
	const drafts: Drafts = { one: latest, two: edited };
	const result = finishSave(drafts, "one", edited.graph, 2);
	const current = load(result.one, saved);
	assert.equal(current.graph, latest.graph);
	assert.equal(current.base.revision, 2);
	assert.equal(dirty(current), true);
	assert.equal(dirty(restore(current, "undo")), false);
	assert.equal(result.two, edited);
	assert.equal(finishSave(result, "one", edited.graph, 2), result);
	const discarded = { two: edited };
	assert.equal(finishSave(discarded, "one", edited.graph, 2), discarded);
});

it("a failed save keeps the original revision, edits and undo history", () => {
	const result = finishSave({ one: beginSave(edited) }, "one", edited.graph);
	const current = load(result.one, original);
	assert.equal(current.saving, undefined);
	assert.equal(current.base.revision, 1);
	assert.equal(current.graph, edited.graph);
	assert.equal(dirty(current), true);
	assert.equal(dirty(restore(current, "undo")), false);
});
