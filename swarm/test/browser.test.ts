// Opt in with PI_ROAM_BROWSER_TESTS=1 and CHROMIUM_BIN. The server, browser profile
// and model provider are local test fixtures, independent of any signed-in account.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";
import { pluginRoot } from "./plugin-root.ts";

const trigger =
	'[...document.querySelectorAll("[data-composer-below] button")].find(b => b.textContent.trim().startsWith("Swarm "))';
const form = "form:has(input[name=workers])";

test(
	"Swarm limits keep the draft, survive a reload and reset on a phone",
	{ skip: BROWSER_SKIP, timeout: 50_000 },
	async () => {
		const page = await openPage({ plugins: [pluginRoot(), TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, ctx);
		try {
			const { server, as, browser: b } = page;
			const pi = await server.host.root(async (call) => (await call.get(Things, {})).pi({}, call), ctx);
			const provider = await testModelProvider(server, { workspace: pi, by: as, script: ["Goal received."] }, ctx);
			const { workspace } = await server.host.root(
				async (call) =>
					makeWorkspace(
						await call.get(Things, {}),
						SessionWorkspace,
						{
							workspace: pi,
							name: "Swarm test",
							by: { kind: "person", person: as.person },
							input: { model: { provider, model: ids.model("faux-1"), thinking: "off" }, location: null },
						},
						call,
					),
				ctx,
			);
			await page.open(`/w/${pi}/${workspace}?app=pi.coding.app`);
			const status = (text: string) => b.wait(`${trigger}?.textContent.includes(${JSON.stringify(text)})`);
			const openLimits = async () => {
				const selector = await b.evaluate<string>(`"#" + CSS.escape(${trigger}.id)`);
				await b.settled(selector);
				await b.click(selector);
				await b.settled(form);
			};
			await status("No limit");
			await b.type("[data-message]", "/swarm Review the notes");
			await openLimits();
			await b.type("input[name=workers]", "4");
			await b.type("input[name=parallel]", "2");
			await b.type("input[name=turns]", "8");
			await b.enter();
			const saved = "Workers per run 4 · Workers at once 2 · Turns per worker 8";
			await status(saved);
			await b.settled("[data-composer-send]");
			assert.equal(await b.text("[data-message]"), "/swarm Review the notes");
			await b.click("[data-composer-send]");
			await b.wait('document.body.innerText.includes("Goal received.")');
			await b.reload();
			await status(saved);
			await b.size(PHONE);
			await openLimits();
			assert.deepEqual(
				await b.evaluate(`[...document.querySelectorAll("${form} input")].map(field => field.value)`),
				["4", "2", "8"],
			);
			await b.click(`${form} button[type=button]`);
			await status("No limit");
			await b.reload();
			await status("No limit");
			await b.leave();
			assert.deepEqual([b.errors, b.warnings, server.pageErrors, server.errors], [[], [], [], []]);
		} finally {
			await page.close(ctx);
		}
	},
);
