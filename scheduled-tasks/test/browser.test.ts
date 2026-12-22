// The whole of it in a real browser, for people: make a task in the app, run it, read the answer in its session, edit
// and pause it, on a desktop and a phone. Runs only when asked: `PI_ROAM_BROWSER_TESTS=1` and `CHROMIUM_BIN`.

import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";
import { ScheduledApp } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let page: OpenedPage | undefined;
beforeEach(async () => {
	if (BROWSER_SKIP !== false) return;
	page = await openPage({ plugins: [ROOT, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, context);
	const { server, as } = page;
	const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	await testModelProvider(server, { workspace: pi, by: as, script: ["Nothing changed."] }, context);
});
afterEach(async () => page?.close(context));

it("makes, runs, edits and pauses a task", { skip: BROWSER_SKIP, timeout: 60_000 }, async () => {
	const { browser: b, open } = page!;
	const button = (text: string) =>
		`[...document.querySelectorAll("button")].find((one) => one.innerText.trim() === ${JSON.stringify(text)})`;
	const press = async (text: string) => {
		await b.wait(`${button(text)} !== undefined && !${button(text)}.disabled`);
		await b.evaluate(`${button(text)}.click()`);
	};
	await open(`/?app=${ScheduledApp}`);
	await press("New task");
	await b.settled("[data-scheduled-fields] textarea");
	await b.type("[data-scheduled-fields] textarea", "Tell me what changed.");
	await b.type("[data-scheduled-max-runs]", "3");
	await press("Make");
	await b.wait(`document.querySelector("[data-scheduled-row]") !== null`);
	await b.wait(`/Weekdays at 9:00.*Next run/s.test(document.querySelector("[data-scheduled-row]").innerText)`);
	assert.match(await b.text("[data-scheduled-row]"), /^Tell me what changed/);

	// The task, opened from the list: a run by hand and its session.
	await b.settled("[data-scheduled-row]");
	await b.click("[data-scheduled-row]");
	await press("Run now");
	await b.wait(`document.querySelector("[data-scheduled-outcome=started]") !== null`);
	await b.type("[data-scheduled-fields] textarea", " Be brief.");
	await press("Save");
	await b.wait(`document.querySelector("[data-scheduled-editor=saved]") !== null`);
	assert.match(await b.evaluate(`document.querySelector("[data-scheduled-fields] textarea").value`), /Be brief/);
	await b.click("[role=switch]");
	await b.wait(`document.querySelector("[data-scheduled-task=paused]") !== null`);

	await b.size(PHONE);
	await b.settled("[data-scheduled-outcome=started]");
	await b.click("[data-scheduled-outcome=started]");
	await b.wait(`document.body.innerText.includes("Nothing changed.")`);
	// Run by hand, then paused: none of the three is used up, and what follows is said as it stood when the agent was done.
	await b.wait(`document.querySelector("[data-scheduled-note]") !== null`);
	assert.match(await b.text("[data-scheduled-note]"), /^0 of 3 runs done · (Next run .+|Paused)$/);
	if (process.env.SHOT) await b.screenshot(process.env.SHOT);
	assert.deepEqual([b.errors, b.warnings], [[], []]);
});
