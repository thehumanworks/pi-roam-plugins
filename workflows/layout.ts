import type { Graph } from "./schema.ts";

export const STEP_WIDTH = 196;
export const STEP_HEIGHT = 100;
const COLUMN = STEP_WIDTH + 52;
const ROW = STEP_HEIGHT + 44;

export type Point = { x: number; y: number };

/** Left-to-right longest-path layers. Explicit positions stay put; only automatic cards dodge occupied space. */
export function layoutGraph(graph: Graph): ReadonlyMap<string, Point> {
	const ids = [...new Set(graph.nodes.map(({ id }) => id))].sort();
	const successors = new Map(ids.map((id) => [id, new Set<string>()]));
	const incoming = new Map(ids.map((id) => [id, 0]));
	for (const { from, to } of graph.edges) {
		const next = successors.get(from);
		const degree = incoming.get(to);
		if (from === to || next === undefined || degree === undefined || next.has(to)) continue;
		next.add(to);
		incoming.set(to, degree + 1);
	}

	const columns = new Map<string, number>();
	const remaining = new Set(ids);
	while (remaining.size > 0) {
		const first = remaining.values().next().value;
		if (first === undefined) break;
		// Break a cycle deterministically for rendering. Whether the graph is runnable is the caller's decision.
		const id = ids.find((id) => remaining.has(id) && incoming.get(id) === 0) ?? first;
		remaining.delete(id);
		const following = (columns.get(id) ?? 0) + 1;
		for (const next of successors.get(id) ?? []) {
			if (!remaining.has(next)) continue;
			incoming.set(next, (incoming.get(next) ?? 1) - 1);
			columns.set(next, Math.max(following, columns.get(next) ?? 0));
		}
	}

	const layers = new Map<number, string[]>();
	for (const id of ids) {
		const column = columns.get(id) ?? 0;
		const layer = layers.get(column);
		if (layer === undefined) layers.set(column, [id]);
		else layer.push(id);
	}

	const positions = new Map<string, Point>();
	for (const { id, position } of graph.nodes) {
		if (position !== undefined) positions.set(id, { ...position });
	}
	for (const [column, layer] of [...layers].sort(([a], [b]) => a - b)) {
		for (const [index, id] of layer.entries()) {
			if (positions.has(id)) continue;
			const x = column * COLUMN;
			const preferred = (index - (layer.length - 1) / 2) * ROW;
			let y = preferred;
			for (let distance = 1; overlaps(x, y, positions); distance++) {
				const offset = Math.ceil(distance / 2) * ROW;
				y = preferred + (distance % 2 === 1 ? offset : -offset);
			}
			positions.set(id, { x, y });
		}
	}
	return positions;
}

function overlaps(x: number, y: number, positions: ReadonlyMap<string, Point>): boolean {
	for (const point of positions.values()) {
		if (Math.abs(x - point.x) < STEP_WIDTH + 12 && Math.abs(y - point.y) < STEP_HEIGHT + 16) return true;
	}
	return false;
}
