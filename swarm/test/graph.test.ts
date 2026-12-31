import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLimits } from "../core/commands.ts";
import { normalize, readyWorkers, validateLimits } from "../core/graph.ts";
import type { Receipt } from "../core/types.ts";

const node = (name: string, ...after: string[]) => ({ name, task: "review", after });
test("reject invalid assignments and graphs including cycles in a disconnected component", () => {
	for (const workers of [
		[],
		[node("x"), node("x")],
		[node("x", "x")],
		[node(" x")],
		[node("x\nq")],
		[node("x", "missing")],
		[node("x", "y", "y"), node("y")],
		[node("a"), node("b", "c"), node("c", "b")],
		[{ name: "x", task: " " }],
	]) {
		assert.throws(() => normalize({ goal: "review", workers }));
	}
	assert.throws(() => normalize({ goal: "  ", workers: [node("x")] }));
});

test("a long reversed chain validates and blocks transitively without recursion or a hidden size cap", () => {
	const workers = Array.from({ length: 12000 }, (_, i) => (i ? node(String(i), String(i - 1)) : node("0"))).reverse();
	const plan = normalize({ goal: "review", workers });
	const receipts: Receipt[] = workers.map(({ name }) => ({ name, status: name === "0" ? "failed" : "queued" }));
	assert.deepEqual(readyWorkers(plan, receipts), []);
	assert.equal(receipts[0]!.status, "blocked");
});

test("limit controls accept only unique, positive, safe integers and clear omitted keys", () => {
	assert.deepEqual(parseLimits("turns=4 parallel=2  workers=7"), { turns: 4, parallel: 2, workers: 7 });
	assert.deepEqual(parseLimits("reset"), {});
	assert.deepEqual(validateLimits({ parallel: 1 }), { parallel: 1 });
	for (const raw of [
		"workers=0",
		"turns=-2",
		"parallel=2.5",
		"workers=2 workers=1",
		"unknown=1",
		"parallel=9007199254740992",
		"reset turns=1",
	])
		assert.throws(() => parseLimits(raw));
	for (const parallel of [NaN, Infinity, -1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1])
		assert.throws(() => validateLimits({ parallel }));
});
