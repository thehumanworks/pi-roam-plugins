// The agents' tools through a real worker: a task made in the session comes back to its chat, ends by itself, and is
// changed and read from scripts.

import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, epochNow } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let t: TestServer;
let h: TestHarness;
beforeEach(async () => {
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(t, { plugins: [ROOT] }, context);
});
afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		await t?.close(context);
	}
});

/** What script `code` returns, run by the agent. */
async function script(code: string): Promise<string> {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await h.ask("Go on.", context)).status, "done");
	return h.results()[0]!.text;
}

it("makes, reads, pauses and refuses tasks from a script", async () => {
	const text = await script(`
		const T = "nothumanwork__scheduled__task__";
		const { task } = await tools[T + "make"]({ name: "CI", prompt: "Look at CI.", schedule: { kind: "cron", expression: "*/10 * * * *" } });
		const before = await tools[T + "read"]({ task });
		const after = await tools[T + "change"]({ task, enabled: false });
		const three = await tools[T + "make"]({ name: "Boats", prompt: "Draw a boat.", schedule: { kind: "cron", expression: "* * * * *" }, maxRuns: 3 });
		const limited = await tools[T + "read"](three);
		await tools.pi__things__workspace__remove({ thing: three.task });
		const listed = await tools.pi__things__workspace__things({ kind: "nothumanwork__scheduled__task" });
		const refused = await tools[T + "change"]({ task, schedule: { kind: "once", at: "2001-01-01T09:00" } }).catch(String);
		return { task, before, after, limited, listed, refused };
	`);
	const { task, before, after, limited, listed, refused } = JSON.parse(text.slice(text.indexOf("{")));
	assert.equal(before.task.prompt, "Look at CI.");
	assert.ok(before.task.nextAt > epochNow(), "waits for its next run");
	const days = (Date.parse(before.task.schedule.until) - epochNow()) / 86_400_000;
	assert.ok(days > 28 && days < 31, "ends in a month");
	assert.deepEqual([limited.task.maxRuns, limited.task.ran], [3, 0]);
	assert.equal(limited.task.schedule.until, undefined, "its limit is its end");
	assert.deepEqual([after.enabled, after.nextAt], [false, 0]);
	assert.deepEqual(
		listed.map((row: { thing: string }) => row.thing),
		[task],
	);
	assert.match(refused, /its time has passed/);
});
