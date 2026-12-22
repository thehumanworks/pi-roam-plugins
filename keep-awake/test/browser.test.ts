// The switch in a real browser, in Pi's Settings. Runs only when asked: `PI_ROAM_BROWSER_TESTS=1` and `CHROMIUM_BIN`.

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { BROWSER_SKIP, DESKTOP, type OpenedPage, openPage, owner } from "@earendil-works/pi-roam/v1/testing";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let page: OpenedPage | undefined;
afterEach(async () => page?.close(context));

it("turns on and off, and stays on after a reload", { skip: BROWSER_SKIP, timeout: 60_000 }, async () => {
	page = await openPage({ plugins: [ROOT], as: owner, viewport: DESKTOP }, context);
	const { browser: b, server } = page;
	const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const status = (kind: string) => b.wait(`document.querySelector("[data-awake=${kind}]") !== null`);
	const press = async () => {
		await b.evaluate(`document.querySelector("[data-awake]").scrollIntoView({ block: "center" })`);
		await b.click("[data-awake]");
	};
	await page.open(`/w/${pi}/settings`);
	await status("off");
	await press();
	await status(process.platform === "win32" ? "unsupported" : "on");
	await b.reload();
	await status("on");
	await press();
	await status("off");
	assert.deepEqual([b.errors, b.warnings], [[], []]);
});
