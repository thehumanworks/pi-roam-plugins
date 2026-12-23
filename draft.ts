import { equal } from "@earendil-works/pi-roam/v1";
import type { Graph, Saved } from "./contract.ts";

type Base = Pick<Saved, "revision" | "graph">;
export type Draft = {
	base: Base;
	graph: Graph;
	past: Graph[];
	future: Graph[];
	field?: string;
	saving?: Graph;
};
export type Drafts = Record<string, Draft | undefined>;

export function dirty(draft: Draft | undefined): boolean {
	return !!draft && !equal(draft.graph, draft.base.graph);
}

// Clean history belongs to one revision. A different saved graph is a conflict only
// when we still have local edits. Wait for our own save reply before adopting its echo.
export function load(draft: Draft | undefined, saved: Base): Draft {
	if (draft) {
		if (draft.saving || draft.base.revision >= saved.revision) return draft;
		if (dirty(draft) && !equal(draft.graph, saved.graph)) return draft;
	}
	return { base: { revision: saved.revision, graph: saved.graph }, graph: saved.graph, past: [], future: [] };
}

export function revise(current: Draft, graph: Graph, field?: string): Draft {
	const append = field === undefined || current.field !== field || !dirty(current);
	return {
		...current,
		graph,
		field,
		past: append ? [...current.past.slice(-39), current.graph] : current.past,
		future: [],
	};
}
export function restore(current: Draft, action: "undo" | "redo"): Draft {
	const undo = action === "undo";
	const target = undo ? current.past.at(-1) : current.future.at(-1);
	if (!target) return current;
	return {
		...current,
		field: undefined,
		graph: target,
		past: undo ? current.past.slice(0, -1) : [...current.past, current.graph],
		future: undo ? [...current.future, current.graph] : current.future.slice(0, -1),
	};
}

export function beginSave(current: Draft): Draft {
	return { ...current, saving: current.graph, field: undefined };
}

// The caller may have left the editor. Only advance the matching draft's baseline;
// never replace edits made since submission or resurrect a discarded draft.
export function finishSave(drafts: Drafts, id: string, submitted: Graph, revision?: number): Drafts {
	const current = drafts[id];
	if (current?.saving !== submitted) return drafts;
	const base = revision === undefined ? current.base : { revision, graph: submitted };
	return { ...drafts, [id]: { ...current, base, saving: undefined } };
}
