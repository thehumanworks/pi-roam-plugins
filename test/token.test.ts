import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { BROWSER_SKIP, DESKTOP, openPage, owner } from "@earendil-works/pi-roam/v1/testing";
import { WorkflowKind, WorkflowsApp } from "../contract.ts";
import { chain } from "../examples.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

test(
	"a second tab rotating or disabling a webhook removes the first tab's token and copy button",
	{ skip: BROWSER_SKIP, timeout: 45_000 },
	async (t) => {
		const page = await openPage({ plugins: [root], as: owner, viewport: DESKTOP }, context);
		t.after(() => page.close(context));
		const { browser: b, server } = page;
		const graph = chain([
			{ kind: "trigger", mode: "webhook", id: "start", label: "Webhook" },
			{ kind: "output", format: "text", id: "result", label: "Result" },
		]);
		await server.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const workspace = await things.pi({}, ctx);
			await makeThing(
				things,
				WorkflowKind,
				{ workspace, name: "Two tabs", by: { kind: "person", person: page.as.person }, input: { graph } },
				ctx,
			);
		}, context);
		await page.open(`/?app=${WorkflowsApp}`);
		await b.click("[data-workflow-row]");
		await b.click("[data-mode=steps]");
		await b.click("[data-step=start]");
		const issue = async () => {
			await b.click("[data-enable]");
			await b.click("[data-confirm-trigger]");
			await b.wait(
				`document.querySelector('[data-webhook-token]')?.textContent.length === 43 && document.body.innerText.includes('Copy token')`,
			);
		};
		const cleared = async () => {
			await b.wait(
				`!document.querySelector('[data-webhook-token]') && !document.body.innerText.includes('Copy token')`,
			);
			assert.ok(await b.evaluate(`!!document.querySelector('[data-enable]')`));
		};
		await issue();
		assert.ok(await b.evaluate(`!!(window.other = window.open(location.href))`));
		const clickOther = async (selector: string) => {
			const button = `other.document.querySelector(${JSON.stringify(selector)})`;
			await b.wait(`${button} && !${button}.disabled`);
			await b.evaluate(`${button}.click()`);
		};
		await clickOther("[data-mode=steps]");
		await clickOther("[data-step=start]");
		await clickOther("[data-enable]");
		await clickOther("[data-confirm-trigger]");
		await b.wait(`other.document.querySelector('[data-webhook-token]')`);
		await cleared();
		assert.equal(await b.text("[data-enable]"), "Rotate token");
		await issue();
		await b.wait(`!other.document.querySelector('[data-webhook-token]')`);
		await b.evaluate(
			`Array.from(other.document.querySelectorAll('button')).find(button => button.textContent === 'Disable webhook').click()`,
		);
		await cleared();
		assert.equal(await b.text("[data-enable]"), "Enable webhook");
		assert.deepEqual([b.errors, b.warnings, server.errors], [[], [], []]);
	},
);
